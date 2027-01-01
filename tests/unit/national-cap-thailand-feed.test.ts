/**
 * Thailand's national CAP feed, the shipped TMD map entry, driven through the real NationalCapService
 * behind the axios seam (G70), then through get_alerts and get_weather_summary (G19) with
 * reverseCountry stubbed to 'th' (G48) and a Google fake built with a key (it must never be called).
 *
 * The clock is the capture instant of the live probe, 2026-12-11T09:19:00Z (G67). The fixtures are
 * trimmed by hand from the live TMD bodies: the element names, the `xml-stylesheet` line, the two
 * `<atom:link>` elements ahead of `<link>`, the `<image>` block, the BOM, the stamp forms (offset
 * `+07:00` in the documents, `+0700` in the index), the missing `references` and `onset`, the
 * `geocode` members and a `<Signature>` element (placeholder text) are the live ones. The rings are
 * live vertices, kept to 4 or 5 points. The descriptions are shortened. Boundaries are literals
 * (G160). Every row passes `detail: 'full'` (the default renders counts only).
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';

// CacheConfig reads this at import (G21). With the cache off the cache-key rows would pass untested.
const { mockGet, savedCacheEnabled } = vi.hoisted(() => {
  const saved = process.env.CACHE_ENABLED;
  process.env.CACHE_ENABLED = 'true';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'national-cap-thailand-test';
  return { mockGet: vi.fn(), savedCacheEnabled: saved };
});

afterAll(() => {
  if (savedCacheEnabled === undefined) delete process.env.CACHE_ENABLED;
  else process.env.CACHE_ENABLED = savedCacheEnabled;
});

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
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';

const NOW = new Date('2026-12-11T09:19:00Z');

const INDEX_URL = 'https://www.tmd.go.th/en/api/xml/CAP';
const URL_ACTIVE = 'https://www.tmd.go.th/uploads/CAP/en/CAPTMD20261211050943_2.xml';
const URL_EXPIRED = 'https://www.tmd.go.th/uploads/CAP/en/CAPTMD20261209055045_2.xml';

/** Inside the first ring of the active alert. */
const POINT_RING_ONE = { latitude: 6.8802, longitude: 101.3553 };
/** Inside the second ring of the same area (a one-ring reader fails here). */
const POINT_RING_TWO = { latitude: 6.888, longitude: 101.36 };
/** Bangkok: inside the expired alert's ring, outside the active one. */
const POINT_OUTSIDE = { latitude: 13.7563, longitude: 100.5018 };

const BOM = '\uFEFF';

const SIGNATURE =
  '<Signature xmlns="http://www.w3.org/2000/09/xmldsig#">\r\n' +
  '    <SignedInfo>\r\n' +
  '      <CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315" />\r\n' +
  '      <SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256" />\r\n' +
  '      <Reference URI="">\r\n        <DigestValue>placeholder-digest</DigestValue>\r\n      </Reference>\r\n' +
  '    </SignedInfo>\r\n    <SignatureValue>placeholder-signature</SignatureValue>\r\n' +
  '    <KeyInfo><X509Data><X509Certificate>placeholder-certificate</X509Certificate></X509Data></KeyInfo>\r\n' +
  '  </Signature>';

function geocode(value: string): string {
  return (
    `      <geocode>\r\n        <valueName>ISO3166-2</valueName>\r\n        <value>${value}</value>\r\n      </geocode>\r\n`
  );
}

interface Doc {
  id: string;
  sent: string;
  effective: string;
  expires: string;
  description: string;
  areaDesc: string;
  rings: string[];
  geocodes: string[];
}

function doc(d: Doc): string {
  return (
    `${BOM}<?xml version="1.0" encoding="utf-8"?>\r\n<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">\r\n` +
    `  <identifier>${d.id}</identifier>\r\n  <sender>TMD</sender>\r\n  <sent>${d.sent}</sent>\r\n` +
    `  <status>Actual</status>\r\n  <msgType>Alert</msgType>\r\n  <scope>Public</scope>\r\n  <info>\r\n` +
    `    <language>en-US</language>\r\n    <category>Met</category>\r\n    <event>Heavy Rain</event>\r\n` +
    `    <urgency>Expected</urgency>\r\n    <severity>Severe</severity>\r\n    <certainty>Possible</certainty>\r\n` +
    `    <effective>${d.effective}</effective>\r\n    <expires>${d.expires}</expires>\r\n` +
    `    <senderName>TMD</senderName>\r\n    <headline>Heavy Rain Risk Area</headline>\r\n` +
    `    <description>${d.description}</description>\r\n` +
    `    <web>https://www.tmd.go.th/en/forecast/daily</web>\r\n    <area>\r\n` +
    `      <areaDesc>${d.areaDesc}</areaDesc>\r\n` +
    d.rings.map(r => `      <polygon>${r}</polygon>\r\n`).join('') +
    d.geocodes.map(geocode).join('') +
    `    </area>\r\n  </info>\r\n  ${SIGNATURE}\r\n</alert>`
  );
}

const ACTIVE_DOC = doc({
  id: 'TMD20261211050943_2-en',
  sent: '2026-12-11T06:00:00+07:00',
  effective: '2026-12-11T06:00:00+07:00',
  expires: '2026-12-11T18:00:00+07:00',
  description: 'The northeast monsoon prevails over the Gulf and the South. People should beware of heavy rains.',
  areaDesc: 'Pattani Narathiwat',
  rings: [
    '6.877201,101.360821 6.877201,101.355155 6.886267,101.349942 6.877201,101.360821',
    '6.883774,101.371247 6.884227,101.359688 6.892386,101.351076 6.894426,101.359915 6.883774,101.371247'
  ],
  geocodes: ['TH-94', 'TH-96']
});

// The expired alert keeps its live expires (two days before NOW) and its live Bangkok area.
const EXPIRED_DOC = doc({
  id: 'TMD20261209055045_2-en',
  sent: '2026-12-09T05:44:00+07:00',
  effective: '2026-12-09T06:00:00+07:00',
  expires: '2026-12-09T18:00:00+07:00',
  description: 'Another high-pressure system covers the South of China, including Bangkok and vicinity.',
  areaDesc: 'Bangkok Samut Prakan Nonthaburi',
  rings: ['13.9,100.3 13.9,100.7 13.5,100.7 13.5,100.3 13.9,100.3'],
  geocodes: ['TH-10', 'TH-11', 'TH-12']
});

const CHANNEL_HEAD =
  `<?xml version="1.0" encoding="utf-8"?>\n` +
  `<?xml-stylesheet type="text/xsl" href="https://www.tmd.go.th/rss/en/rss-style.xsl"?>\n` +
  `<rss xmlns:atom="http://www.w3.org/2005/Atom" version="2.0">\n  <channel>\n` +
  `    <atom:link rel="hub" href="//alert-hub.appspot.com" />\n` +
  `    <atom:link rel="self" href="https://www.tmd.go.th/en/api/xml/CAP" type="application/rss+xml" />\n` +
  `    <title>Latest alerts from Thai Meteorological Department (TMD)</title>\n` +
  `    <link>https://www.tmd.go.th/en/api/xml/CAP</link>\n` +
  `    <description>Latest alerts from Thai Meteorological Department (TMD)</description>\n` +
  `    <language>en</language>\n    <copyright>public domain</copyright>\n` +
  `    <pubDate>Fri, 11 Dec 2026 16:19:00 +0700</pubDate>\n` +
  `    <lastBuildDate>Fri, 11 Dec 2026 16:19:00 +0700</lastBuildDate>\n` +
  `    <docs>https://cyber.harvard.edu/rss/rss.html</docs>\n    <image>\n` +
  `      <title>Latest alerts from Thai Meteorological Department (TMD)</title>\n` +
  `      <url>https://www.tmd.go.th/CustomTheme3/logoes/logo_colorcmyk.png</url>\n` +
  `      <link>https://www.tmd.go.th/en/api/xml/CAP</link>\n    </image>\n`;

const CHANNEL_TITLE = '\n    <title>Latest alerts from Thai Meteorological Department (TMD)</title>';
const CHANNEL_LINK = '\n    <link>https://www.tmd.go.th/en/api/xml/CAP</link>';

/** The channel head without one of its own elements. */
function without(element: string): string {
  const head = CHANNEL_HEAD.replace(element, '');
  if (head.length !== CHANNEL_HEAD.length - element.length) {
    throw new Error('fixture: the element is not in the channel head');
  }
  return head;
}

function item(link: string, guid: string, pubDate: string): string {
  return (
    `    <item>\n      <title>Heavy Rain</title>\n      <link>${link}</link>\n` +
    `      <description>Heavy rain.</description>\n` +
    `      <author>info_service@tmd.mail.go.th (Thai Meteorological Department)</author>\n` +
    `      <guid isPermaLink="false">${guid}</guid>\n      <pubDate>${pubDate}</pubDate>\n    </item>\n`
  );
}

function index(items: string, head = CHANNEL_HEAD): string {
  return `${head}${items}  </channel>\n</rss>`;
}

// The item pubDate runs about 7 hours before the CAP `sent`: it is only the cache stamp.
const ITEM_ACTIVE = item(URL_ACTIVE, 'TMD20261211050943_2-en', 'Thu, 10 Dec 2026 23:00:00 +0700');
const ITEM_EXPIRED = item(URL_EXPIRED, 'TMD20261209055045_2-en', 'Tue, 08 Dec 2026 22:44:00 +0700');
const TWO_ITEMS = index(ITEM_ACTIVE + ITEM_EXPIRED);
const QUIET = index('');

let routes: Record<string, string> = {};

function setRoutes(indexBody: string, docs: Record<string, string> = {}): void {
  routes = { [INDEX_URL]: indexBody, ...docs };
  mockGet.mockImplementation((url: string) => {
    const body = routes[url];
    return body === undefined
      ? Promise.reject({ response: { status: 404 } })
      : Promise.resolve({ data: body, status: 200 });
  });
}

const requested = (): string[] => mockGet.mock.calls.map(call => call[0] as string);

function service(): NationalCapService {
  return new NationalCapService({
    feeds: { th: NATIONAL_CAP_FEEDS.th },
    now: () => NOW,
    backoffJitter: () => 0.5
  });
}

interface Stubs {
  noaa: NOAAService;
  store: LocationStore;
  geocoding: GeocodingService;
  meteoAlarm: MeteoAlarmService;
  geoMet: GeoMetService;
  nominatim: NominatimService;
  google: GoogleWeatherService;
  getPublicAlerts: ReturnType<typeof vi.fn>;
}

function stubs(): Stubs {
  const getPublicAlerts = vi.fn(async () => ({ alerts: [], covered: true }));
  return {
    noaa: {
      getStations: vi.fn(async () => ({ features: [] })),
      getAlerts: vi.fn(async () => ({ features: [] }))
    } as unknown as NOAAService,
    store: { get: vi.fn(() => undefined) } as unknown as LocationStore,
    geocoding: { search: vi.fn(async () => []) } as unknown as GeocodingService,
    meteoAlarm: { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    geoMet: { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
    nominatim: { reverseCountry: vi.fn(async () => 'th') } as unknown as NominatimService,
    // A Google fake built WITH a key: Thailand must still never reach it.
    google: { isKeyAvailable: vi.fn(() => true), getPublicAlerts } as unknown as GoogleWeatherService,
    getPublicAlerts
  };
}

interface Point {
  latitude: number;
  longitude: number;
}

type Caller = (cap: NationalCapService, point: Point, s: Stubs) => Promise<string>;

const alertsText: Caller = async (cap, point, s) => {
  const out = await handleGetAlerts(
    { ...point, detail: 'full' }, s.noaa, s.store, s.geocoding, s.meteoAlarm, s.geoMet, s.nominatim, s.google, cap
  );
  return out.content[0].text;
};

/** `get_weather_summary` with `include: ['alerts']` (G19). */
const summaryText: Caller = async (cap, point, s) => {
  const out = await handleGetWeatherSummary(
    { ...point, include: ['alerts'], detail: 'full' },
    s.noaa,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    s.store,
    s.geocoding,
    s.meteoAlarm,
    s.geoMet,
    s.nominatim,
    s.google,
    cap
  );
  return out.content[0].text;
};

const SHAPE_ERROR = 'TMD alert feed index has an unexpected shape';
const ATTRIBUTION = 'TMD (Thai Meteorological Department), via its public CAP feed (public domain)';

function count(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/** Why no answer of this feed is an all-clear: the warning kinds seen in it. */
const REASON =
  "Only heavy rain warnings have been seen in this list, so a warning of another kind (strong wind, high waves, storms) can be missing here (TMD's own site: https://www.tmd.go.th).";

describe('Thailand national CAP feed (the shipped TMD map entry)', () => {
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

  describe('map shape', () => {
    it('carries the design values by literal', () => {
      const feed = NATIONAL_CAP_FEEDS.th;
      expect(feed.name).toBe('Thailand');
      expect(feed.indexUrl).toBe('https://www.tmd.go.th/en/api/xml/CAP');
      expect(feed.indexKind).toBe('rss');
      expect(feed.polygonSource).toBe('inline');
      expect(feed.preferLanguage).toBe('en');
      expect(feed.publisher).toBe('TMD');
      expect(feed.attribution).toBe(ATTRIBUTION);
      expect(feed.allowedHosts).toEqual(['www.tmd.go.th']);
      expect(feed.allowedPathPrefixes).toEqual(['/uploads/CAP/']);
      expect(feed.strictIndexShape).toBe(true);
    });

    it('sets no other option', () => {
      const feed = NATIONAL_CAP_FEEDS.th;
      expect(feed.indexMaxAgeDays).toBeUndefined();
      expect(feed.maxPointsPerRing).toBeUndefined();
      expect(feed.maxDocumentBytes).toBeUndefined();
      expect(feed.documentFetchConcurrency).toBeUndefined();
      expect(feed.requestsPerMinute).toBeUndefined();
      expect(feed.quietIndexLinkHosts).toBeUndefined();
      expect(feed.upgradeHttpLinks).toBeUndefined();
      expect(feed.linkHostAliases).toBeUndefined();
      expect(feed.htmlIndexFallback).toBeUndefined();
    });
  });

  describe('service read', () => {
    it('returns the active alert with its rings from one area; the expired one is requested and filtered', async () => {
      setRoutes(TWO_ITEMS, { [URL_ACTIVE]: ACTIVE_DOC, [URL_EXPIRED]: EXPIRED_DOC });
      const result = await service().getWarnings('th');

      expect(result.warnings).toHaveLength(1);
      expect(result.unavailableCount).toBe(0);
      const warning = result.warnings[0];
      expect(warning.event).toBe('Heavy Rain');
      expect(warning.countryCode).toBe('th');
      expect(warning.language).toBe('en-US');
      expect(warning.sent).toBe('2026-12-11T06:00:00+07:00');
      expect(warning.polygons).toHaveLength(2);
      for (const ring of warning.polygons) {
        expect(ring[0]).toEqual(ring[ring.length - 1]);
      }
      expect(warning.areaDesc).toContain('Pattani Narathiwat');
      expect(requested()).toContain(URL_EXPIRED);
    });
  });

  describe.each([
    ['get_alerts', alertsText],
    ['get_weather_summary alerts section', summaryText]
  ] as Array<[string, Caller]>)('through %s', (_name, call) => {
    it('renders a point inside the first ring from the document, never the item pubDate', async () => {
      setRoutes(TWO_ITEMS, { [URL_ACTIVE]: ACTIVE_DOC, [URL_EXPIRED]: EXPIRED_DOC });
      const s = stubs();
      const text = await call(service(), POINT_RING_ONE, s);

      expect(text).toContain('Weather Alerts — Thailand');
      expect(text).toContain('**Heavy Rain**');
      expect(text).toContain('**Issued:** 2026-12-11 06:00 (+07:00)');
      expect(text).toContain('**Expires:** 2026-12-11 18:00 (+07:00)');
      expect(text).not.toContain('**Onset:**');
      expect(count(text, ATTRIBUTION)).toBe(1);
      expect(text).not.toContain('Another high-pressure system');
      expect(text).not.toContain('Bangkok and vicinity');
      expect(text).not.toContain('2026-12-10');
      expect(s.getPublicAlerts).not.toHaveBeenCalled();
    });

    it('also matches a point inside a second ring of the same area', async () => {
      setRoutes(TWO_ITEMS, { [URL_ACTIVE]: ACTIVE_DOC, [URL_EXPIRED]: EXPIRED_DOC });
      const s = stubs();
      const text = await call(service(), POINT_RING_TWO, s);

      expect(text).toContain('**Heavy Rain**');
      expect(text).not.toContain('✅');
      expect(s.getPublicAlerts).not.toHaveBeenCalled();
    });

    it('gives no all-clear, with the elsewhere count, for a point outside the ring', async () => {
      setRoutes(TWO_ITEMS, { [URL_ACTIVE]: ACTIVE_DOC, [URL_EXPIRED]: EXPIRED_DOC });
      const s = stubs();
      const text = await call(service(), POINT_OUTSIDE, s);

      expect(text).not.toContain('✅');
      expect(text).toContain('ℹ️ **No active weather alert found for this point. This is not an all-clear.**');
      expect(text).toContain(`1 active warning elsewhere in Thailand, none covering this point. ${REASON}*`);
      expect(text).not.toContain('**Heavy Rain**');
      expect(s.getPublicAlerts).not.toHaveBeenCalled();
    });

    it('reads a quiet live-shape channel as a list with no warning, requesting only the index', async () => {
      setRoutes(QUIET);
      const s = stubs();
      const text = await call(service(), POINT_OUTSIDE, s);

      expect(text).not.toContain('✅');
      expect(text).not.toContain('nationwide');
      expect(text).toContain("ℹ️ **No active warning found in TMD's feed. This is not an all-clear.**");
      expect(text).toContain(`*Checked against TMD's public CAP feed. ${REASON}*`);
      expect(requested()).toEqual([INDEX_URL]);
      expect(s.getPublicAlerts).not.toHaveBeenCalled();
    });

    it.each([
      ['an error element in the channel', index('', `${CHANNEL_HEAD}    <error>Service unavailable</error>\n`)],
      ['an HTML page', '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>Checking</body></html>'],
      // Both keep the <atom:link> elements and the <image> title and link, which must not stand in.
      ['a quiet channel with no link', index('', without(CHANNEL_LINK))],
      ['a quiet channel with no title', index('', without(CHANNEL_TITLE))]
    ])('refuses %s, never an all-clear', async (_label, body) => {
      setRoutes(body);
      const s = stubs();
      if (call === alertsText) {
        await expect(call(service(), POINT_OUTSIDE, s)).rejects.toThrow(SHAPE_ERROR);
      } else {
        const text = await call(service(), POINT_OUTSIDE, s);
        expect(text).toContain('## alerts (unavailable)');
        expect(text).not.toContain('✅');
      }
      expect(s.getPublicAlerts).not.toHaveBeenCalled();
    });

    it.each([
      ['another host', 'https://evil.example/uploads/CAP/en/x.xml'],
      ['this host outside the path prefix', 'https://www.tmd.go.th/uploads/other/x.xml'],
      ['http on this host', 'http://www.tmd.go.th/uploads/CAP/en/x.xml']
    ])('never requests a link on %s, counts it and discloses it', async (_label, link) => {
      setRoutes(index(item(link, 'TMD-bad-link', 'Thu, 10 Dec 2026 23:00:00 +0700')));
      const s = stubs();
      const text = await call(service(), POINT_OUTSIDE, s);

      expect(requested()).toEqual([INDEX_URL]);
      expect(text).toContain(
        '1 alert in the TMD feed could not be loaded and is not shown — this is not an all-clear for those alerts.'
      );
      expect(text).not.toContain('✅');
      expect(s.getPublicAlerts).not.toHaveBeenCalled();
    });
  });
});
