import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';

// The seam the service calls is the axios instance's `get` (G70). Rejections go through the
// service's registered error interceptor, as in national-cap-argentina-feed.test.ts.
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
import { isAllowedFeedUrl, upgradeFeedLink } from '../../src/utils/capParse.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed } from '../../src/types/cap.js';

/**
 * `NationalCapFeed.linkHostAliases` and its step in `upgradeFeedLink`: a feed-supplied link on a
 * named host is fetched from another host already on `allowedHosts`, and `isAllowedFeedUrl` stays
 * the only gate. Every expected URL is a literal (G160), never read from the alias map.
 */

const ALIAS_FEED = {
  allowedHosts: ['ssl.example.ar'],
  allowedPathPrefixes: ['/feeds/CAP/'],
  linkHostAliases: { 'forms.example.ar': 'ssl.example.ar' }
};

const BOTH_FEED = { ...ALIAS_FEED, upgradeHttpLinks: true };

const NO_ALIAS_FEED = {
  allowedHosts: ['ssl.example.ar'],
  allowedPathPrefixes: ['/feeds/CAP/']
};

function expectUnchangedAndRefused(url: string): void {
  const out = upgradeFeedLink(url, ALIAS_FEED);
  expect(out).toBe(url);
  expect(isAllowedFeedUrl(out, ALIAS_FEED)).toBe(false);
}

describe('upgradeFeedLink with linkHostAliases', () => {
  describe('aliased and allowed', () => {
    it('an http link on the alias host is fetched from the target over https', () => {
      const out = upgradeFeedLink('http://forms.example.ar/feeds/CAP/a.xml', ALIAS_FEED);
      expect(out).toBe('https://ssl.example.ar/feeds/CAP/a.xml');
      expect(isAllowedFeedUrl(out, ALIAS_FEED)).toBe(true);
    });

    it('an https link on the alias host is aliased the same way', () => {
      const out = upgradeFeedLink('https://forms.example.ar/feeds/CAP/a.xml', ALIAS_FEED);
      expect(out).toBe('https://ssl.example.ar/feeds/CAP/a.xml');
      expect(isAllowedFeedUrl(out, ALIAS_FEED)).toBe(true);
    });

    it('an uppercase scheme and host are aliased', () => {
      const out = upgradeFeedLink('HTTP://FORMS.example.ar/feeds/CAP/a.xml', ALIAS_FEED);
      expect(out).toBe('https://ssl.example.ar/feeds/CAP/a.xml');
      expect(isAllowedFeedUrl(out, ALIAS_FEED)).toBe(true);
    });

    it('keeps path, query and fragment byte for byte, where the parser would rewrite them (G145)', () => {
      const out = upgradeFeedLink('http://forms.example.ar/feeds/CAP/a.xml?x=a b&y=%7e#frag', ALIAS_FEED);
      expect(out).toBe('https://ssl.example.ar/feeds/CAP/a.xml?x=a b&y=%7e#frag');
    });
  });

  describe('returned unchanged and refused by the allowlist', () => {
    it('userinfo', () => {
      expectUnchangedAndRefused('http://user@forms.example.ar/feeds/CAP/a.xml');
    });

    it('user:pw userinfo', () => {
      expectUnchangedAndRefused('http://user:pw@forms.example.ar/feeds/CAP/a.xml');
    });

    it('an explicit :80, which the parser drops', () => {
      expectUnchangedAndRefused('http://forms.example.ar:80/feeds/CAP/a.xml');
    });

    it('an explicit :443 on https, which the parser drops', () => {
      expectUnchangedAndRefused('https://forms.example.ar:443/feeds/CAP/a.xml');
    });

    it('an explicit :8080', () => {
      expectUnchangedAndRefused('http://forms.example.ar:8080/feeds/CAP/a.xml');
    });

    it('a trailing dot', () => {
      expectUnchangedAndRefused('http://forms.example.ar./feeds/CAP/a.xml');
    });

    it('a percent-encoded host', () => {
      expectUnchangedAndRefused('http://forms%2Eexample.ar/feeds/CAP/a.xml');
    });

    it('a backslash in the authority', () => {
      expectUnchangedAndRefused('http://forms.example.ar\\@evil.example/feeds/CAP/a.xml');
    });

    it('a single-slash http form', () => {
      expectUnchangedAndRefused('http:/forms.example.ar/feeds/CAP/a.xml');
    });

    it('an aliased link off the path prefixes is rewritten, then refused by path', () => {
      const out = upgradeFeedLink('http://forms.example.ar/other/a.xml', ALIAS_FEED);
      expect(out).toBe('https://ssl.example.ar/other/a.xml');
      expect(isAllowedFeedUrl(out, ALIAS_FEED)).toBe(false);
    });
  });

  describe('a host that is not a key is untouched', () => {
    it.each([
      'http://www.example.ar/feeds/CAP/a.xml',
      'http://xforms.example.ar/feeds/CAP/a.xml',
      'http://forms.example.ar.evil.example/feeds/CAP/a.xml',
      'http://sub.forms.example.ar/feeds/CAP/a.xml'
    ])('%s', url => {
      expectUnchangedAndRefused(url);
    });

    it.each([
      'http://constructor/feeds/CAP/a.xml',
      'http://tostring/feeds/CAP/a.xml',
      'http://hasownproperty/feeds/CAP/a.xml'
    ])('a prototype member name as host is not a key (G117): %s', url => {
      expectUnchangedAndRefused(url);
    });

    it('an unparseable http string is returned as given and does not throw', () => {
      const url = 'http://[forms.example.ar/feeds/CAP/a.xml';
      expect(() => upgradeFeedLink(url, ALIAS_FEED)).not.toThrow();
      expect(upgradeFeedLink(url, ALIAS_FEED)).toBe(url);
    });

    it('a non-http scheme is returned as given', () => {
      expectUnchangedAndRefused('ftp://forms.example.ar/feeds/CAP/a.xml');
    });
  });

  describe('interplay with upgradeHttpLinks', () => {
    it('a feed with both still upgrades an http link on an allowed host', () => {
      const out = upgradeFeedLink('http://ssl.example.ar/feeds/CAP/b.xml', BOTH_FEED);
      expect(out).toBe('https://ssl.example.ar/feeds/CAP/b.xml');
      expect(isAllowedFeedUrl(out, BOTH_FEED)).toBe(true);
    });

    it('a feed with both aliases the alias host', () => {
      const out = upgradeFeedLink('http://forms.example.ar/feeds/CAP/a.xml', BOTH_FEED);
      expect(out).toBe('https://ssl.example.ar/feeds/CAP/a.xml');
    });

    it('a feed with both aliases an https link on the alias host (the step runs before the http-only test)', () => {
      const out = upgradeFeedLink('https://forms.example.ar/feeds/CAP/a.xml', BOTH_FEED);
      expect(out).toBe('https://ssl.example.ar/feeds/CAP/a.xml');
    });

    it('a feed without linkHostAliases returns the alias-host link unchanged, and it is refused', () => {
      const url = 'http://forms.example.ar/feeds/CAP/a.xml';
      const out = upgradeFeedLink(url, NO_ALIAS_FEED);
      expect(out).toBe(url);
      expect(isAllowedFeedUrl(out, NO_ALIAS_FEED)).toBe(false);
    });
  });
});

describe('shipped NATIONAL_CAP_FEEDS alias configuration', () => {
  const HOSTNAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

  it('every alias target is on its own feed allowlist, no alias key is, and both are lowercase hostnames', () => {
    for (const [code, feed] of Object.entries(NATIONAL_CAP_FEEDS)) {
      for (const [key, value] of Object.entries(feed.linkHostAliases ?? {})) {
        expect(feed.allowedHosts, `${code}: target ${value}`).toContain(value);
        expect(feed.allowedHosts, `${code}: key ${key}`).not.toContain(key);
        expect(key, `${code}: key`).toMatch(HOSTNAME);
        expect(value, `${code}: value`).toMatch(HOSTNAME);
      }
    }
  });

  it('ar aliases forms.smn.gob.ar to ssl.smn.gob.ar', () => {
    expect(NATIONAL_CAP_FEEDS.ar.linkHostAliases).toEqual({ 'forms.smn.gob.ar': 'ssl.smn.gob.ar' });
  });

  it('no other feed sets linkHostAliases', () => {
    for (const [code, feed] of Object.entries(NATIONAL_CAP_FEEDS)) {
      if (code === 'ar') continue;
      expect(feed.linkHostAliases, code).toBeUndefined();
    }
  });
});

/**
 * The clock is the live probe instant, 2026-12-05T01:33:33Z (the captured index's own `pubDate`,
 * `probed-at.txt`), G67. The heat document expires 2026-12-05T20:51:00-03:00 (23:51Z), so it is
 * active here. The forms. item is verbatim from the captured index; the fixture is the captured
 * ssl. document, byte for byte.
 */
const NOW = new Date('2026-12-05T01:33:33Z');

const INDEX_URL = 'https://ssl.smn.gob.ar/CAP/AR.php';
const STORM_URL =
  'https://ssl.smn.gob.ar/feeds/CAP/xml_generados/CAP_20261204214701_Tormenta_Llanura_alertas_alertas_32.xml';
const HEAT_SSL_URL = 'https://ssl.smn.gob.ar/feeds/CAP/oladecalor/87904_cap_es.xml';
const HEAT_FIXTURE = readFileSync(
  new URL('../fixtures/smn-oladecalor-87904-cap-es.xml', import.meta.url),
  'utf8'
);

const CHANNEL_HEAD =
  `<?xml version="1.0" encoding="UTF-8"?>\n<?xml-stylesheet type="text/xsl" href="https://ssl.smn.gob.ar/CAP/estilo_ar.xsl"?>\n\n` +
  `<rss xmlns:geo="http://www.w3.org/2003/01/geo/wgs84_pos#" xmlns:dc="http://purl.org/dc/elements/1.1/" ` +
  `xmlns:atom="http://www.w3.org/2005/Atom" version="2.0">\n\n<channel>\n\n` +
  `<title>Ultimos Avisos publicados por el Servicio Meteorologico Nacional (SMN) de Argentina</title>\n\n` +
  `<link>https://ssl.smn.gob.ar/CAP/AR.php</link>\n\n` +
  `<description>Ultimos Avisos publicados por el Servicio Meteorologico Nacional (SMN) de Argentina</description>\n\n` +
  `<dc:publisher>Servicio Meteorologico Nacional (SMN) de Argentina</dc:publisher>\n\n<language>es</language>\n\n` +
  `<copyright>Copyright 2025 SMN | Derechos de autor, Servicio Meteorologico Nacional (SMN). Licencia CC BY 4.0.</copyright>\n\n` +
  `<atom:link href="https://ssl.smn.gob.ar/CAP/AR.php" rel="self" type="application/rss+xml"/>\n\n` +
  `<pubDate>Sat, 05 Dec 2026 01:33:33 GMT</pubDate>\n\n<lastBuildDate>Sat, 05 Dec 2026 01:33:33 GMT</lastBuildDate>\n\n`;

const STORM_ITEM =
  `<item>\n\n\n<title>Tormentas</title>\n\n<link>${STORM_URL}</link>\n\n\n` +
  `<description>El área será afectada por tormentas de variada intensidad, algunas localmente fuertes. Estas podrían estar acompañadas por abundantes lluvias en cortos períodos, granizo ocasional, ráfagas fuertes y actividad eléctrica frecuente. Se esperan valores de precipitación acumulada entre 20 y 50 mm, que pueden ser superados en forma puntual.</description>\n\n` +
  `<guid>${STORM_URL}</guid>\n\n<pubDate>Sat, 05 Dec 2026 01:00:01 GMT</pubDate>\n\n</item>\n\n\n`;

const HEAT_ITEM =
  `<item>\n\n\n<title>ALERTA AMARILLA por Temperaturas Extremas Calor</title>\n\n` +
  `<link>http://forms.smn.gob.ar/feeds/CAP/oladecalor/87904_cap_es.xml</link>\n\n\n` +
  `<description>El Servicio Meteorologico Nacional ha emitido una ALERTA AMARILLA para la Ciudad de El Calafate y alrededores&gt;</description>\n\n` +
  `<guid>http://forms.smn.gob.ar/feeds/CAP/oladecalor/87904_cap_es.xml</guid>\n\n` +
  `<pubDate>Fri, 04 Dec 2026 21:29:30 GMT</pubDate>\n\n</item>\n\n\n`;

const INDEX = `${CHANNEL_HEAD}${STORM_ITEM}${HEAT_ITEM}</channel>\n\n</rss>\n`;

// A small valid document for the ssl. item (synthetic; active at the frozen clock).
const STORM_DOC =
  `<?xml version="1.0"?>\n<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">` +
  `<identifier>urn:oid:2.49.0.1.32.0.2026.12.04.21.47.01</identifier><sender>smn@smn.gob.ar</sender>` +
  `<sent>2026-12-04T21:47:01-03:00</sent><status>Actual</status><msgType>Alert</msgType><scope>Public</scope>` +
  `<info><language>es-AR</language><category>Met</category><event>Tormenta</event><urgency>Future</urgency>` +
  `<severity>Moderate</severity><certainty>Likely</certainty><expires>2026-12-05T21:47:01-03:00</expires>` +
  `<headline>Tormenta</headline><description>Tormentas.</description>` +
  `<area><areaDesc></areaDesc><polygon>-34,-60.2 -34,-60 -34.5,-60 -34.5,-60.2 -34,-60.2</polygon></area>` +
  `</info></alert>`;

function route(): void {
  mockGet.mockImplementation((url: string) => {
    if (url === INDEX_URL) return Promise.resolve({ data: INDEX, status: 200 });
    if (url === STORM_URL) return Promise.resolve({ data: STORM_DOC, status: 200 });
    if (url === HEAT_SSL_URL) return Promise.resolve({ data: HEAT_FIXTURE, status: 200 });
    return Promise.reject(new Error(`unexpected URL in test: ${url}`));
  });
}

const requested = (): string[] => mockGet.mock.calls.map(call => String(call[0]));

describe('NationalCapService: SMN heat warning linked on forms.smn.gob.ar (live capture)', () => {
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

  function serviceFor(feed: NationalCapFeed): NationalCapService {
    return new NationalCapService({ feeds: { ar: feed }, now: () => NOW, backoffJitter: () => 0.5 });
  }

  it('the shipped ar entry loads the heat warning from ssl.smn.gob.ar', async () => {
    route();
    const result = await serviceFor(NATIONAL_CAP_FEEDS.ar).getWarnings('ar');

    const heat = result.warnings.find(w => w.event === 'TEMPERATURAS EXTREMAS CALOR - ALERTA AMARILLA');
    expect(heat).toBeDefined();
    expect(heat?.identifier).toBe('urn:oid:2.49.0.1.32.0.2026.12.04.20.51.00');
    expect(result.unavailableCount).toBe(0);
    expect(requested().filter(url => url.includes('/oladecalor/'))).toEqual([
      'https://ssl.smn.gob.ar/feeds/CAP/oladecalor/87904_cap_es.xml'
    ]);
    expect(requested().some(url => url.includes('forms.smn.gob.ar'))).toBe(false);
    expect(requested().some(url => url.includes('www3.'))).toBe(false);
  });

  it('without linkHostAliases the heat item is never requested and is counted unavailable', async () => {
    route();
    const result = await serviceFor({ ...NATIONAL_CAP_FEEDS.ar, linkHostAliases: undefined }).getWarnings('ar');

    expect(result.warnings.map(w => w.event)).toEqual(['Tormenta']);
    expect(result.unavailableCount).toBe(1);
    expect(requested().some(url => url.includes('/oladecalor/'))).toBe(false);
  });
});
