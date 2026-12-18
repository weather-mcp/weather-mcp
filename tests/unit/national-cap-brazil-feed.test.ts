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
import { isAllowedFeedUrl } from '../../src/utils/capParse.js';
import { logger } from '../../src/utils/logger.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { NationalCapFeed } from '../../src/types/cap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';

/**
 * The clock every fixture is anchored to (G67): 2026-12-03T14:22:00Z, the probe instant. The
 * fixtures are trimmed from the live INMET captures (probe 2026-12-03): element names, the default
 * CAP namespace, the standalone="no" prolog, the pubDate form (RFC 822, +0000, the onset wall clock)
 * and the stamp formats are the live ones. The Update's in-window pubDate is synthetic (R1): the
 * live expired T24:00 Update's own stamp is outside the 7-day window at this instant.
 * Boundaries are literals, never the imported constants (G160).
 */
const NOW = new Date('2026-12-03T14:22:00Z');

const BASE = 'https://apiprevmet3.inmet.gov.br/avisos/rss/';
const INDEX_URL = 'https://apiprevmet3.inmet.gov.br/avisos/rss';

interface Item {
  id: number;
  title: string;
  pubDate?: string;
}

function item(i: Item): string {
  const stamp = i.pubDate === undefined ? '' : `<pubDate>${i.pubDate}</pubDate>`;
  return (
    `<item>\n<title>${i.title}</title>\n<link>${BASE}${i.id}</link>\n<guid>${BASE}${i.id}</guid>\n` +
    `<description><![CDATA[<table><tr><th>Status</th><td>Alert</td></tr></table>]]></description>\n${stamp}\n</item>\n`
  );
}

const CHANNEL_HEAD =
  `<?xml version="1.0" encoding="UTF-8" ?>\n<rss version="2.0">\n<channel>\n<title>Avisos</title>\n` +
  `<link>https://avisos.inmet.gov.br</link>\n<description>Avisos atuais na América do Sul</description>\n` +
  `<copyright>public domain</copyright>\n<language>pt-BR</language>\n<pubDate>Thu, 03 Dec 2026 14:22:00 +0000</pubDate>\n`;

function index(items: string, head = CHANNEL_HEAD): string {
  return `${head}${items}</channel>\n</rss>`;
}

interface Doc {
  id: number;
  msgType?: 'Alert' | 'Cancel' | 'Update';
  event: string;
  severity: string;
  onset: string;
  expires: string;
  references?: string;
}

function doc(d: Doc): string {
  const refs = d.references ? `<references>${d.references}</references>` : '';
  const lat = -15 - (d.id % 7);
  const ring = `${lat},-48 ${lat},-47 ${lat - 1},-47 ${lat - 1},-48 ${lat},-48`;
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="no"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">` +
    `<identifier>urn:oid:2.49.0.0.76.0.2026.${d.id}.1</identifier><sender>info.aviso@inmet.gov.br</sender>` +
    `<sent>2026-12-03T12:45:27-03:00</sent><status>Actual</status><msgType>${d.msgType ?? 'Alert'}</msgType>` +
    `<scope>Public</scope>${refs}<info><language>pt-BR</language><category>Met</category><event>${d.event}</event>` +
    `<responseType>Prepare</responseType><urgency>Future</urgency><severity>${d.severity}</severity>` +
    `<certainty>Likely</certainty><onset>${d.onset}</onset><expires>${d.expires}</expires>` +
    `<senderName>Instituto Nacional de Meteorologia</senderName>` +
    `<headline>Aviso de ${d.event}. Severidade Grau: ${d.severity}</headline>` +
    `<description>Chuva entre 20 e 30 mm/h, ventos intensos (40-60 km/h) e queda de granizo.</description>` +
    `<instruction>Obtenha mais informações junto à Defesa Civil (telefone 199).</instruction>` +
    `<web>https://avisos.inmet.gov.br/${d.id}</web>` +
    `<area><areaDesc>Aviso para as áreas: Centro Goiano ${d.id}</areaDesc><polygon>${ring}</polygon></area>` +
    `</info></alert>`
  );
}

// Five items, non-uniform events and severities (G13), against NOW = 2026-12-03T14:22:00Z.
const ID_LIVE = 56582; // in-window Alert, live
const ID_CANCEL = 56583; // in-window Cancel whose referenced original is not in the index
const ID_UPDATE = 56560; // in-window Update, expires T24:00 on 2026-11-25 (expired)
const ID_OLD = 56500; // pubDate 9 days before now (out of the 7-day window)
const ID_FUTURE = 56588; // pubDate 2 days after now (a future onset), Alert, live

const DOCS: Record<number, string> = {
  [ID_LIVE]: doc({
    id: ID_LIVE,
    event: 'Tempestade',
    severity: 'Moderate',
    onset: '2026-12-03T00:00:00-03:00',
    expires: '2026-12-04T23:59:00-03:00'
  }),
  [ID_CANCEL]: doc({
    id: ID_CANCEL,
    msgType: 'Cancel',
    event: 'Baixa Umidade',
    severity: 'Severe',
    onset: '2026-12-03T00:00:00-03:00',
    expires: '2026-12-04T23:59:00-03:00',
    references: 'info.aviso@inmet.gov.br,urn:oid:2.49.0.0.76.0.2026.1.1,2026-12-02T12:00:00-03:00'
  }),
  [ID_UPDATE]: doc({
    id: ID_UPDATE,
    msgType: 'Update',
    event: 'Chuvas Intensas',
    severity: 'Extreme',
    onset: '2026-11-24T00:00:00-03:00',
    expires: '2026-11-25T24:00:00-03:00',
    references: 'info.aviso@inmet.gov.br,urn:oid:2.49.0.0.76.0.2026.2.1,2026-11-24T12:00:00-03:00'
  }),
  [ID_OLD]: doc({
    id: ID_OLD,
    event: 'Ventos Costeiros',
    severity: 'Moderate',
    onset: '2026-11-24T00:00:00-03:00',
    expires: '2026-12-04T23:59:00-03:00'
  }),
  [ID_FUTURE]: doc({
    id: ID_FUTURE,
    event: 'Acumulado de Chuva',
    severity: 'Severe',
    onset: '2026-12-05T14:22:00-03:00',
    expires: '2026-12-06T23:59:00-03:00'
  })
};

const ITEMS: Item[] = [
  { id: ID_FUTURE, title: 'Aviso de Acumulado de Chuva', pubDate: 'Sat, 05 Dec 2026 14:22:00 +0000' },
  { id: ID_CANCEL, title: 'Aviso de Baixa Umidade', pubDate: 'Thu, 03 Dec 2026 00:00:00 +0000' },
  { id: ID_LIVE, title: 'Aviso de Tempestade', pubDate: 'Thu, 03 Dec 2026 00:00:00 +0000' },
  { id: ID_UPDATE, title: 'Aviso de Chuvas Intensas', pubDate: 'Sat, 28 Nov 2026 00:00:00 +0000' },
  { id: ID_OLD, title: 'Aviso de Ventos Costeiros', pubDate: 'Tue, 24 Nov 2026 14:22:00 +0000' }
];

function ok(data: string): Promise<{ data: string; status: number }> {
  return Promise.resolve({ data, status: 200 });
}

function route(indexBody: string): void {
  mockGet.mockImplementation((url: string) => {
    if (url === INDEX_URL) {
      return ok(indexBody);
    }
    const match = /\/avisos\/rss\/(\d+)$/.exec(url);
    const body = match ? DOCS[Number(match[1])] : undefined;
    return body === undefined ? Promise.reject(new Error('unexpected URL')) : ok(body);
  });
}

const FIVE = index(ITEMS.map(item).join(''));
const requested = (): string[] => mockGet.mock.calls.map(call => call[0] as string);

describe('Brazil national CAP feed (the shipped INMET map entry)', () => {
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
      feeds: { br: feedOverride ?? NATIONAL_CAP_FEEDS.br },
      now: () => NOW,
      backoffJitter: () => 0.5
    });
  }

  describe('fixture read', () => {
    it('returns the two live Alerts; the Cancel and the expired Update are filtered, not unavailable', async () => {
      route(FIVE);
      const result = await serviceFor().getWarnings('br');

      expect(result.warnings.map(w => w.event).sort()).toEqual(['Acumulado de Chuva', 'Tempestade']);
      expect(result.unavailableCount).toBe(0);
      expect(result.polygonUnavailableCount).toBe(0);
      for (const warning of result.warnings) {
        expect(warning.language).toBe('pt-BR');
        expect(warning.countryCode).toBe('br');
        expect(warning.polygons).toHaveLength(1);
        const ring = warning.polygons[0];
        expect(ring).toHaveLength(5);
        expect(ring[0]).toEqual(ring[ring.length - 1]);
      }
      const tempestade = result.warnings.find(w => w.event === 'Tempestade');
      expect(tempestade?.instruction).toContain('Obtenha mais informações junto à Defesa Civil');
      expect(tempestade?.description).toContain('Chuva entre 20 e 30 mm/h, ventos intensos');
    });
  });

  describe('window before fetch', () => {
    it('requests the index and the four in-window documents only; the 9-day-old item is never requested', async () => {
      route(FIVE);
      await serviceFor().getWarnings('br');

      const urls = requested();
      expect(urls).toHaveLength(5);
      expect(urls).toContain(INDEX_URL);
      for (const id of [ID_FUTURE, ID_CANCEL, ID_LIVE, ID_UPDATE]) {
        expect(urls).toContain(`${BASE}${id}`);
      }
      expect(urls).not.toContain(`${BASE}${ID_OLD}`);
    });

    it('an item with no pubDate is fetched (a missing stamp is kept)', async () => {
      route(index(item({ id: ID_LIVE, title: 'Aviso de Tempestade' })));
      const result = await serviceFor().getWarnings('br');

      expect(requested()).toContain(`${BASE}${ID_LIVE}`);
      expect(result.warnings).toHaveLength(1);
    });

    it('mutation row: without indexMaxAgeDays the old item is fetched (the window is what excludes it)', async () => {
      route(FIVE);
      const unwindowed: NationalCapFeed = { ...NATIONAL_CAP_FEEDS.br, indexMaxAgeDays: undefined };
      await serviceFor(unwindowed).getWarnings('br');

      expect(requested()).toContain(`${BASE}${ID_OLD}`);
    });

    it('the window is seven days, from literals: 7 days minus a minute is kept, plus a minute is dropped', async () => {
      const keptStamp = new Date(NOW.getTime() - (7 * 86_400_000 - 60_000)).toUTCString().replace('GMT', '+0000');
      const droppedStamp = new Date(NOW.getTime() - (7 * 86_400_000 + 60_000)).toUTCString().replace('GMT', '+0000');
      route(
        index(
          item({ id: ID_LIVE, title: 'kept', pubDate: keptStamp }) +
            item({ id: ID_OLD, title: 'dropped', pubDate: droppedStamp })
        )
      );
      await serviceFor().getWarnings('br');

      expect(requested()).toContain(`${BASE}${ID_LIVE}`);
      expect(requested()).not.toContain(`${BASE}${ID_OLD}`);
    });
  });

  describe('T24:00 (D10)', () => {
    it('Date.parse reads hour 24 as the next day 00:00, and the Update is expired at now', async () => {
      expect(Date.parse('2026-11-25T24:00:00-03:00')).toBe(Date.parse('2026-11-26T03:00:00.000Z'));
      expect(new Date(Date.parse('2026-11-25T24:00:00-03:00')).toISOString()).toBe('2026-11-26T03:00:00.000Z');

      route(FIVE);
      const result = await serviceFor().getWarnings('br');
      expect(requested()).toContain(`${BASE}${ID_UPDATE}`);
      expect(result.warnings.map(w => w.event)).not.toContain('Chuvas Intensas');
    });
  });

  describe('strict + windowed RSS', () => {
    it('a channel <error> refuses the index with the generic shape message', async () => {
      route(index('', CHANNEL_HEAD + '<error>maintenance</error>\n'));
      await expect(serviceFor().getWarnings('br')).rejects.toThrow('INMET alert feed index has an unexpected shape');
    });

    it('no items and a foreign channel link throws', async () => {
      const head = CHANNEL_HEAD.replace('https://avisos.inmet.gov.br', 'https://evil.example');
      route(index('', head));
      await expect(serviceFor().getWarnings('br')).rejects.toThrow('INMET alert feed index has an unexpected shape');
    });

    it('no items and an http: quiet host link throws', async () => {
      const head = CHANNEL_HEAD.replace('https://avisos.inmet.gov.br', 'http://avisos.inmet.gov.br');
      route(index('', head));
      await expect(serviceFor().getWarnings('br')).rejects.toThrow('INMET alert feed index has an unexpected shape');
    });

    it('the real quiet envelope (title Avisos, link on avisos.inmet.gov.br) is an honest empty; only the index is requested', async () => {
      route(index(''));
      const result = await serviceFor().getWarnings('br');

      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(0);
      expect(requested()).toEqual([INDEX_URL]);
    });

    it('mutation row: without quietIndexLinkHosts the real quiet envelope is refused', async () => {
      route(index(''));
      const noQuiet: NationalCapFeed = { ...NATIONAL_CAP_FEEDS.br, quietIndexLinkHosts: undefined };
      await expect(serviceFor(noQuiet).getWarnings('br')).rejects.toThrow('INMET alert feed index has an unexpected shape');
    });

    it('mutation row: without strictIndexShape a titled channel with a foreign link would not be refused', async () => {
      const head = CHANNEL_HEAD.replace('https://avisos.inmet.gov.br', 'https://evil.example');
      route(index('', head));
      const lax: NationalCapFeed = { ...NATIONAL_CAP_FEEDS.br, strictIndexShape: undefined };
      const result = await serviceFor(lax).getWarnings('br');
      expect(result.warnings).toEqual([]);
    });

    it('a windowed index whose every item is old is the same honest empty, with no document requested', async () => {
      route(index(item({ id: ID_OLD, title: 'old', pubDate: 'Tue, 24 Nov 2026 14:22:00 +0000' })));
      const result = await serviceFor().getWarnings('br');

      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(0);
      expect(requested()).toEqual([INDEX_URL]);
    });

    describe('every item aged out (codex-B2)', () => {
      const OLD = item({ id: ID_OLD, title: 'Aviso stale', pubDate: 'Tue, 24 Nov 2026 12:00:00 +0000' });
      const MAINTENANCE_HEAD = CHANNEL_HEAD.replace('<title>Avisos</title>', '<title>Maintenance</title>').replace(
        'https://avisos.inmet.gov.br',
        'https://example.invalid'
      );

      async function alertsAtBrasilia(service: NationalCapService): Promise<string> {
        const out = await handleGetAlerts(
          { latitude: -15.7939, longitude: -47.8828 },
          { getAlerts: vi.fn() } as unknown as NOAAService,
          { get: vi.fn(() => undefined) } as unknown as LocationStore,
          { search: vi.fn(async () => []) } as unknown as GeocodingService,
          { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
          { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
          { reverseCountry: vi.fn(async () => 'br') } as unknown as NominatimService,
          { isKeyAvailable: vi.fn(() => true), getPublicAlerts: vi.fn() } as unknown as GoogleWeatherService,
          service
        );
        return out.content[0].text;
      }

      it('a foreign maintenance channel with one 9-day-old item throws; no document is requested', async () => {
        route(index(OLD, MAINTENANCE_HEAD));
        await expect(serviceFor().getWarnings('br')).rejects.toThrow('INMET alert feed index has an unexpected shape');
        expect(requested()).toEqual([INDEX_URL]);
      });

      it('the same body through get_alerts is refused, never a ✅ all-clear', async () => {
        route(index(OLD, MAINTENANCE_HEAD));
        let text: string | undefined;
        let failure: unknown;
        try {
          text = await alertsAtBrasilia(serviceFor());
        } catch (error) {
          failure = error;
        }
        expect(text).toBeUndefined();
        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toBe('INMET alert feed index has an unexpected shape');
      });

      it('control: the real Avisos channel with one 9-day-old item is an honest empty through get_alerts', async () => {
        route(index(OLD));
        const text = await alertsAtBrasilia(serviceFor());
        expect(text).toContain('✅ **No active weather alerts for your location in Brazil.**');
        expect(requested()).toEqual([INDEX_URL]);
      });
    });

    it('an <item/> member is counted unavailable, never dropped (G4)', async () => {
      route(index(item({ id: ID_LIVE, title: 'Aviso de Tempestade', pubDate: 'Thu, 03 Dec 2026 00:00:00 +0000' }) + '<item/>\n'));
      const result = await serviceFor().getWarnings('br');

      expect(result.warnings).toHaveLength(1);
      expect(result.unavailableCount).toBe(1);
    });
  });

  describe('allowlist', () => {
    const feed = NATIONAL_CAP_FEEDS.br;

    it('accepts its own document path and refuses the quiet host, http, a port and a foreign path', () => {
      expect(isAllowedFeedUrl('https://apiprevmet3.inmet.gov.br/avisos/rss/56588', feed)).toBe(true);
      expect(isAllowedFeedUrl('https://avisos.inmet.gov.br/56588', feed)).toBe(false);
      // The quiet host is refused on the host alone, even under the document path prefix.
      expect(isAllowedFeedUrl('https://avisos.inmet.gov.br/avisos/rss/56588', feed)).toBe(false);
      expect(isAllowedFeedUrl('http://apiprevmet3.inmet.gov.br/avisos/rss/56588', feed)).toBe(false);
      expect(isAllowedFeedUrl('https://apiprevmet3.inmet.gov.br:8443/avisos/rss/56588', feed)).toBe(false);
      expect(isAllowedFeedUrl('https://apiprevmet3.inmet.gov.br/avisos/other/1', feed)).toBe(false);
    });

    it('an index item linking to the quiet host is counted unavailable, never dropped (F1)', async () => {
      const offList = FIVE.split(BASE).join('https://avisos.inmet.gov.br/avisos/rss/');
      mockGet.mockImplementation(() => ok(offList));
      const result = await serviceFor().getWarnings('br');

      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(4);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });
  });

  describe('map shape', () => {
    it('br sets the window, the strict shape and the quiet host, and no bound, fan-out or rate override', () => {
      const feed = NATIONAL_CAP_FEEDS.br;
      expect(feed.indexMaxAgeDays).toBe(7);
      expect(feed.strictIndexShape).toBe(true);
      expect(feed.quietIndexLinkHosts).toEqual(['avisos.inmet.gov.br']);
      expect(feed.allowedHosts).toEqual(['apiprevmet3.inmet.gov.br']);
      expect(feed.preferLanguage).toBe('pt');
      expect(feed.maxDocumentBytes).toBeUndefined();
      expect(feed.maxPointsPerRing).toBeUndefined();
      expect(feed.documentFetchConcurrency).toBeUndefined();
      expect(feed.requestsPerMinute).toBeUndefined();
    });
  });
});
