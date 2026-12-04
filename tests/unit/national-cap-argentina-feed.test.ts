import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// The seam the service calls is the axios instance's `get` (G70), mocked the way
// national-cap-brazil-feed.test.ts does. An empty body would be '' (G111); no row here needs one.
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
import { isAllowedFeedUrl } from '../../src/utils/capParse.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed } from '../../src/types/cap.js';

/**
 * The clock every fixture is anchored to (G67): 2026-12-04T07:50:28Z, the instant of the live probe
 * (the RSS channel's own `pubDate`). The fixtures are trimmed from the live SMN captures: element names,
 * the `xml-stylesheet` prolog line, the default and the `cap:` prefixed root, the `es-AR` language, the
 * empty `areaDesc` and the pubDate form (RFC 822, GMT) are the live
 * ones. Synthetic: the `expires` of the active documents (the live ones had lapsed by the probe
 * instant, so they are moved past it), the accented letters (the live documents send them as `&#xE1;`-style numeric character references; the shared fixture uses the letters, as the Mexico and Brazil fixtures do, and one row below sends the live reference form, which the shared parser decodes), the Update chain (the live feed's Updates reference identifiers
 * outside the index) and each ring (cut to a closed 5-point ring). The expired item keeps its live
 * `expires`. Boundaries are literals, never imported constants (G160).
 */
const NOW = new Date('2026-12-04T07:50:28Z');

const INDEX_URL = 'https://ssl.smn.gob.ar/CAP/AR.php';
const SSL = 'https://ssl.smn.gob.ar/feeds/CAP/xml_generados/';
const URL_ALERT_A = `${SSL}CAP_20261203090727_Tormenta_Llanura_alertas_alertas_1.xml`;
const URL_UPDATE = `${SSL}CAP_20261203090727_Tormenta_Llanura_alertas_alertas_2.xml`;
const URL_ALERT_B = `${SSL}CAP_20261203090729_Viento_Patagonia_alertas_alertas_1.xml`;
const URL_EXPIRED = `${SSL}CAP_20261203090728_Lluvia_Cordillera_alertas_alertas_1.xml`;
const URL_HEAT_HTTP = 'http://www3.smn.gob.ar/feeds/CAP/oladecalor/87803_cap_es.xml';
const URL_HEAT_HTTPS = 'https://www3.smn.gob.ar/feeds/CAP/oladecalor/87803_cap_es.xml';

const ID_A = 'urn:oid:2.49.0.1.32.0.2026.12.03.09.07.27';
const SENT_A = '2026-12-03T09:07:27-03:00';

interface Item {
  title: string;
  link: string;
  pubDate: string;
}

function item(i: Item): string {
  return (
    `<item>\n\n<title>${i.title}</title>\n\n<link>${i.link}</link>\n\n` +
    `<description>${i.title}. Descripcion del aviso.</description>\n\n<guid>${i.link}</guid>\n\n` +
    `<pubDate>${i.pubDate}</pubDate>\n\n</item>\n\n`
  );
}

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
  `<pubDate>Fri, 04 Dec 2026 07:50:28 GMT</pubDate>\n\n<lastBuildDate>Fri, 04 Dec 2026 07:50:28 GMT</lastBuildDate>\n\n`;

function index(items: string, head = CHANNEL_HEAD): string {
  return `${head}${items}</channel>\n\n</rss>`;
}

interface Doc {
  id: string;
  sent: string;
  msgType?: 'Alert' | 'Update';
  references?: string;
  event: string;
  expires: string;
  description?: string;
  instruction?: string;
  lat: number;
}

function ring(lat: number): string {
  return `${lat},-65.2 ${lat},-65.0 ${lat - 0.5},-65.0 ${lat - 0.5},-65.2 ${lat},-65.2`;
}

function doc(d: Doc): string {
  const refs = d.references ? `<references>${d.references}</references>` : '';
  return (
    `<?xml version="1.0"?>\n<?xml-stylesheet type="text/xsl" href="https://ssl.smn.gob.ar/feeds/CAP/estilo_cap_interno_2026.xsl"?>\n` +
    `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${d.id}</identifier><sender>smn@smn.gob.ar</sender>` +
    `<sent>${d.sent}</sent><status>Actual</status><msgType>${d.msgType ?? 'Alert'}</msgType><scope>Public</scope>${refs}` +
    `<info><language>es-AR</language><category>Met</category><event>${d.event}</event><urgency>Future</urgency>` +
    `<severity>Moderate</severity><certainty>Likely</certainty><onset>${d.sent}</onset><expires>${d.expires}</expires>` +
    `<senderName>Servicio Meteorologico Nacional (SMN) de Argentina</senderName><headline>${d.event}</headline>` +
    `<description>${d.description ?? 'El área será afectada por tormentas fuertes.'}</description>` +
    `<instruction>${d.instruction ?? 'Evitá salir. Alejate de zonas inundables.'}</instruction>` +
    `<web>https://www.smn.gob.ar/alertas</web><contact>pronos@smn.gob.ar</contact>` +
    `<area><areaDesc></areaDesc><polygon>${ring(d.lat)}</polygon></area></info></alert>`
  );
}

// The heat-wave product: `cap:` prefixed root, no <language>, no <onset>, two areas (five live),
// `---` text with the live padding, an `http:` <web> link. Its `expires` is synthetic (see NOW).
const HEAT_DOC =
  `<?xml version = "1.0" encoding = "UTF-8"?>\n\t\t<?xml-stylesheet type="text/xsl"  href="../../alerta_cap_es.xsl"?>\n` +
  `\t\t<cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">\n` +
  `\t\t<cap:identifier>urn:oid:2.49.0.1.32.0.2026.12.02.20.53.00</cap:identifier><cap:sender>smn@smn.gob.ar</cap:sender>` +
  `<cap:sent>2026-12-02T20:53:00-03:00</cap:sent><cap:status>Actual</cap:status><cap:msgType>Alert</cap:msgType>` +
  `<cap:scope>Public</cap:scope><cap:info>\n\t\t\t\t\t\t<cap:category>Met</cap:category>\n` +
  `\t\t\t\t\t\t<cap:event>TEMPERATURAS EXTREMAS CALOR - ALERTA AMARILLA</cap:event><cap:urgency>Immediate</cap:urgency>` +
  `<cap:severity>Moderate</cap:severity><cap:certainty>Observed</cap:certainty>` +
  `<cap:expires>2026-12-05T20:53:00-03:00</cap:expires>` +
  `<cap:senderName>SERVICIO METEOROLOGICO NACIONAL - ARGENTINA</cap:senderName>` +
  `<cap:headline>ALERTA AMARILLA POR TEMPERATURAS EXTREMAS CALOR</cap:headline>` +
  `<cap:description> --- </cap:description><cap:instruction> --- </cap:instruction>` +
  `<cap:web>http://www3.smn.gob.ar/feeds/CAP/oladecalor/87803_cap_en.xml</cap:web><cap:area>\n` +
  `\t\t\t\t\t\t\t\t<cap:areaDesc>Alto Rio Senguer y alrededores</cap:areaDesc>\n` +
  `\t\t\t\t\t\t\t\t\t\t<cap:polygon>${ring(-45)}</cap:polygon>\n\t\t\t\t\t\t\t\t</cap:area>\n` +
  `\t\t\t\t\t   <cap:area>\n\t\t\t\t\t\t\t\t<cap:areaDesc>Esquel y alrededores</cap:areaDesc>\n` +
  `\t\t\t\t\t\t\t\t\t\t<cap:polygon>${ring(-43)}</cap:polygon>\n\t\t\t\t\t\t\t\t</cap:area>\n` +
  `\t\t\t\t\t   </cap:info>\n\t\t\t\t</cap:alert>`;

const DOCS: Record<string, string> = {
  [URL_ALERT_A]: doc({
    id: ID_A,
    sent: SENT_A,
    event: 'Tormenta',
    expires: '2026-12-05T14:59:59-03:00',
    lat: -34
  }),
  [URL_UPDATE]: doc({
    id: 'urn:oid:2.49.0.1.32.0.2026.12.04.04.30.00',
    sent: '2026-12-04T04:30:00-03:00',
    msgType: 'Update',
    references: `smn@smn.gob.ar,${ID_A},${SENT_A}`,
    event: 'Tormenta fuerte',
    expires: '2026-12-05T20:59:59-03:00',
    lat: -34
  }),
  [URL_ALERT_B]: doc({
    id: 'urn:oid:2.49.0.1.32.0.2026.12.03.09.07.29',
    sent: '2026-12-03T09:07:29-03:00',
    event: 'Viento',
    expires: '2026-12-05T08:59:59-03:00',
    lat: -40
  }),
  // The live expired document: its own identifier, sent and expires (lapsed a day before NOW).
  [URL_EXPIRED]: doc({
    id: 'urn:oid:2.49.0.1.32.0.2026.12.03.09.06.13',
    sent: '2026-12-03T09:06:13-03:00',
    event: 'Lluvias',
    expires: '2026-12-03T14:59:59-03:00',
    lat: -22
  }),
  [URL_HEAT_HTTPS]: HEAT_DOC
};

const ITEMS: Item[] = [
  { title: 'Tormenta', link: URL_ALERT_A, pubDate: 'Fri, 04 Dec 2026 07:00:02 GMT' },
  { title: 'Tormenta fuerte', link: URL_UPDATE, pubDate: 'Fri, 04 Dec 2026 07:00:02 GMT' },
  { title: 'Viento', link: URL_ALERT_B, pubDate: 'Fri, 04 Dec 2026 07:00:02 GMT' },
  { title: 'Lluvias', link: URL_EXPIRED, pubDate: 'Fri, 04 Dec 2026 07:00:02 GMT' },
  { title: 'TEMPERATURAS EXTREMAS CALOR - ALERTA AMARILLA', link: URL_HEAT_HTTP, pubDate: 'Fri, 04 Dec 2026 07:00:02 GMT' }
];

function ok(data: string): Promise<{ data: string; status: number }> {
  return Promise.resolve({ data, status: 200 });
}

function route(indexBody: string): void {
  mockGet.mockImplementation((url: string) => {
    if (url === INDEX_URL) {
      return ok(indexBody);
    }
    const body = DOCS[url];
    return body === undefined ? Promise.reject(new Error('unexpected URL')) : ok(body);
  });
}

const FIVE = index(ITEMS.map(item).join(''));
const requested = (): string[] => mockGet.mock.calls.map(call => call[0] as string);

describe('Argentina national CAP feed (the shipped SMN map entry)', () => {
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

  function serviceFor(feedOverride?: NationalCapFeed): NationalCapService {
    return new NationalCapService({
      feeds: { ar: feedOverride ?? NATIONAL_CAP_FEEDS.ar },
      now: () => NOW,
      backoffJitter: () => 0.5
    });
  }

  describe('fixture read', () => {
    it('returns the Alert, the Update (its referenced Alert superseded) and the heat warning; the expired one is filtered', async () => {
      route(FIVE);
      const result = await serviceFor().getWarnings('ar');

      expect(result.warnings.map(w => w.event).sort()).toEqual([
        'TEMPERATURAS EXTREMAS CALOR - ALERTA AMARILLA',
        'Tormenta fuerte',
        'Viento'
      ]);
      expect(result.unavailableCount).toBe(0);
      expect(result.polygonUnavailableCount).toBe(0);
      for (const warning of result.warnings) {
        expect(warning.countryCode).toBe('ar');
        expect(warning.polygons.length).toBeGreaterThan(0);
        for (const r of warning.polygons) {
          expect(r).toHaveLength(5);
          expect(r[0]).toEqual(r[r.length - 1]);
        }
      }
      const viento = result.warnings.find(w => w.event === 'Viento');
      expect(viento?.language).toBe('es-AR');
      expect(viento?.description).toBe('El área será afectada por tormentas fuertes.');
      expect(viento?.instruction).toBe('Evitá salir. Alejate de zonas inundables.');
      const heat = result.warnings.find(w => w.event?.startsWith('TEMPERATURAS'));
      expect(heat?.polygons).toHaveLength(2);
      expect(heat?.areaDesc).toContain('Alto Rio Senguer y alrededores');
    });

    it('the live numeric-reference form (&#xE1;) decodes to the Spanish text', async () => {
      const live = doc({
        id: 'urn:oid:2.49.0.1.32.0.2026.12.03.09.07.29',
        sent: '2026-12-03T09:07:29-03:00',
        event: 'Viento',
        expires: '2026-12-05T08:59:59-03:00',
        description: 'El &#xE1;rea ser&#xE1; afectada por tormentas fuertes.',
        instruction: 'Evit&#xE1; salir. Alejate de zonas inundables.',
        lat: -40
      });
      const body = index(item({ title: 'Viento', link: URL_ALERT_B, pubDate: 'Fri, 04 Dec 2026 07:00:02 GMT' }));
      mockGet.mockImplementation((url: string) => {
        if (url === INDEX_URL) {
          return ok(body);
        }
        return url === URL_ALERT_B ? ok(live) : Promise.reject(new Error('unexpected URL'));
      });
      const result = await serviceFor().getWarnings('ar');

      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0].description).toBe('El área será afectada por tormentas fuertes.');
      expect(result.warnings[0].instruction).toBe('Evitá salir. Alejate de zonas inundables.');
    });

    it('requests all five documents once; the heat one over https only', async () => {
      route(FIVE);
      await serviceFor().getWarnings('ar');

      const urls = requested();
      expect(urls).toHaveLength(6);
      expect(urls).toContain(INDEX_URL);
      for (const url of [URL_ALERT_A, URL_UPDATE, URL_ALERT_B, URL_EXPIRED, URL_HEAT_HTTPS]) {
        expect(urls).toContain(url);
      }
    });
  });

  describe('https upgrade at the real entry', () => {
    it('the client was called with the https://www3 URL and never with any http: URL', async () => {
      route(FIVE);
      await serviceFor().getWarnings('ar');

      const urls = requested();
      expect(urls).toContain('https://www3.smn.gob.ar/feeds/CAP/oladecalor/87803_cap_es.xml');
      expect(urls.filter(url => url.startsWith('http:'))).toEqual([]);
    });

    it('an http: link on a host off the list is never requested and is counted unavailable (F1)', async () => {
      route(
        index(
          item({ title: 'Viento', link: URL_ALERT_B, pubDate: 'Fri, 04 Dec 2026 07:00:02 GMT' }) +
            item({
              title: 'Evil',
              link: 'http://evil.example/feeds/CAP/x.xml',
              pubDate: 'Fri, 04 Dec 2026 07:00:02 GMT'
            })
        )
      );
      const result = await serviceFor().getWarnings('ar');

      expect(result.warnings).toHaveLength(1);
      expect(result.unavailableCount).toBe(1);
      expect(requested().some(url => url.includes('evil.example'))).toBe(false);
    });

    it('mutation row: without upgradeHttpLinks the heat link is never requested and is counted unavailable', async () => {
      route(FIVE);
      const noUpgrade: NationalCapFeed = { ...NATIONAL_CAP_FEEDS.ar, upgradeHttpLinks: undefined };
      const result = await serviceFor(noUpgrade).getWarnings('ar');

      expect(requested()).not.toContain(URL_HEAT_HTTPS);
      expect(result.unavailableCount).toBe(1);
    });

    it('mutation row: without www3.smn.gob.ar on allowedHosts the heat link is refused and counted unavailable', async () => {
      route(FIVE);
      const noWww3: NationalCapFeed = { ...NATIONAL_CAP_FEEDS.ar, allowedHosts: ['ssl.smn.gob.ar'] };
      const result = await serviceFor(noWww3).getWarnings('ar');

      expect(requested()).not.toContain(URL_HEAT_HTTPS);
      expect(result.unavailableCount).toBe(1);
    });
  });

  describe('--- text', () => {
    it('a description and instruction of the literal --- parse verbatim', async () => {
      route(index(item({ title: 'heat', link: URL_HEAT_HTTP, pubDate: 'Fri, 04 Dec 2026 07:00:02 GMT' })));
      const result = await serviceFor().getWarnings('ar');

      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0].description).toBe('---');
      expect(result.warnings[0].instruction).toBe('---');
    });
  });

  describe('strict RSS', () => {
    it('the live quiet channel (live title and https link on ssl.smn.gob.ar, no items) is an honest empty; only the index is requested', async () => {
      route(index(''));
      const result = await serviceFor().getWarnings('ar');

      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(0);
      expect(requested()).toEqual([INDEX_URL]);
    });

    it('a channel <error> refuses the index with the generic shape message', async () => {
      route(index('', CHANNEL_HEAD + '<error>maintenance</error>\n'));
      await expect(serviceFor().getWarnings('ar')).rejects.toThrow('SMN Argentina alert feed index has an unexpected shape');
    });

    it('mutation row: without strictIndexShape the <error> envelope would not be refused', async () => {
      route(index('', CHANNEL_HEAD + '<error>maintenance</error>\n'));
      const lax: NationalCapFeed = { ...NATIONAL_CAP_FEEDS.ar, strictIndexShape: undefined };
      const result = await serviceFor(lax).getWarnings('ar');
      expect(result.warnings).toEqual([]);
    });

    it('no items and an http: channel link throws (the quiet check takes no upgrade)', async () => {
      const head = CHANNEL_HEAD.replace(
        '<link>https://ssl.smn.gob.ar/CAP/AR.php</link>',
        '<link>http://ssl.smn.gob.ar/CAP/AR.php</link>'
      );
      route(index('', head));
      await expect(serviceFor().getWarnings('ar')).rejects.toThrow('SMN Argentina alert feed index has an unexpected shape');
    });

    it('an HTML body throws', async () => {
      route('<!DOCTYPE html><html><head><title>SMN</title></head><body><p>Avisos</p></body></html>');
      await expect(serviceFor().getWarnings('ar')).rejects.toThrow();
    });

    it('an <item/> member is counted unavailable, never dropped (G4)', async () => {
      route(index(item({ title: 'Viento', link: URL_ALERT_B, pubDate: 'Fri, 04 Dec 2026 07:00:02 GMT' }) + '<item/>\n'));
      const result = await serviceFor().getWarnings('ar');

      expect(result.warnings).toHaveLength(1);
      expect(result.unavailableCount).toBe(1);
    });
  });

  describe('allowlist', () => {
    const feed = NATIONAL_CAP_FEEDS.ar;

    it('accepts both document families and refuses a foreign host, a port and a foreign path', () => {
      expect(isAllowedFeedUrl('https://ssl.smn.gob.ar/feeds/CAP/xml_generados/CAP_x.xml', feed)).toBe(true);
      expect(isAllowedFeedUrl('https://www3.smn.gob.ar/feeds/CAP/oladecalor/87803_cap_es.xml', feed)).toBe(true);
      expect(isAllowedFeedUrl('https://www.smn.gob.ar/feeds/CAP/x.xml', feed)).toBe(false);
      expect(isAllowedFeedUrl('https://ssl.smn.gob.ar:8443/feeds/CAP/x.xml', feed)).toBe(false);
      expect(isAllowedFeedUrl('https://ssl.smn.gob.ar/other/x.xml', feed)).toBe(false);
    });
  });

  describe('map shape', () => {
    it('ar is strict and upgrading, with no window, bound, fan-out, quiet-host or rate override', () => {
      const feed = NATIONAL_CAP_FEEDS.ar;
      expect(feed.strictIndexShape).toBe(true);
      expect(feed.upgradeHttpLinks).toBe(true);
      expect(feed.indexKind).toBe('rss');
      expect(feed.polygonSource).toBe('inline');
      expect(feed.preferLanguage).toBe('es');
      expect(feed.publisher).toBe('SMN Argentina');
      expect(feed.attribution).toBe('SMN Argentina (Servicio Meteorológico Nacional), via its public CAP feed (CC BY 4.0)');
      expect(feed.allowedHosts).toEqual(['ssl.smn.gob.ar', 'www3.smn.gob.ar']);
      expect(feed.allowedPathPrefixes).toEqual(['/CAP/', '/feeds/CAP/']);
      expect(feed.indexMaxAgeDays).toBeUndefined();
      expect(feed.quietIndexLinkHosts).toBeUndefined();
      expect(feed.maxDocumentBytes).toBeUndefined();
      expect(feed.maxPointsPerRing).toBeUndefined();
      expect(feed.documentFetchConcurrency).toBeUndefined();
      expect(feed.requestsPerMinute).toBeUndefined();
    });
  });
});
