/**
 * National CAP records carry their parsed `references` (`referenceIdentities`), so a `Cancel` or
 * `Update` retires the message its reference names, not every record that shares the identifier.
 *
 * Contract rows run through the real seam: `parseCapDocument` -> `flattenCapAlert` ->
 * `filterActiveCapWarnings`. The service rows (polygon hops) and the Argentina handler rows run the
 * shipped `ar` feed key, with the axios seam mocked as in national-cap-identity-dedupe.test.ts (G70),
 * and `reverseCountry` stubbed to `ar` (G225: an invented key falls through to Google's all-clear).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'national-cap-reference-identity-test';
  return { mockGet: vi.fn() };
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
import { flattenCapAlert, parseCapDocument, filterActiveCapWarnings } from '../../src/utils/capParse.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NationalCapFeed, NationalCapWarning } from '../../src/types/cap.js';

const NOW = new Date('2026-12-04T07:50:28Z');
const EXPIRES = '2026-12-05T20:59:59-03:00';
const S1 = 'smn@smn.gob.ar';
const S2 = 'otro@smn.gob.ar';
const T0 = '2026-12-03T09:00:00-03:00';
const T1 = '2026-12-03T10:00:00-03:00';
const T2 = '2026-12-03T11:00:00-03:00';
const RING = '-38.0,-66.0 -38.0,-64.5 -39.5,-64.5 -39.5,-66.0 -38.0,-66.0';
/** Inside RING. */
const POINT = { latitude: -38.85, longitude: -65.35 };

interface Doc {
  sender?: string;
  id: string;
  sent?: string;
  msgType?: 'Alert' | 'Update' | 'Cancel';
  references?: string;
  /** Info-less (a standalone cancellation). */
  noInfo?: boolean;
  headline?: string;
  polygonUrl?: string;
}

function doc(d: Doc): string {
  const refs = d.references ? `<references>${d.references}</references>` : '';
  const headline = d.headline ?? `Aviso ${d.id}`;
  const area = d.polygonUrl
    ? `<parameter><valueName>Polygon URL</valueName><value>${d.polygonUrl}</value></parameter><area><areaDesc>Zona</areaDesc></area>`
    : `<area><areaDesc>Zona</areaDesc><polygon>${RING}</polygon></area>`;
  const info = d.noInfo
    ? ''
    : `<info><language>es-AR</language><category>Met</category><event>${headline}</event><urgency>Future</urgency>` +
      `<severity>Moderate</severity><certainty>Likely</certainty><expires>${EXPIRES}</expires>` +
      `<senderName>SMN</senderName><headline>${headline}</headline><description>Descripcion.</description>` +
      `<instruction>Evitá salir.</instruction>${area}</info>`;
  return (
    `<?xml version="1.0"?>\n<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${d.id}</identifier>` +
    `<sender>${d.sender ?? S1}</sender><sent>${d.sent ?? T0}</sent><status>Actual</status>` +
    `<msgType>${d.msgType ?? 'Alert'}</msgType><scope>Public</scope>${refs}${info}</alert>`
  );
}

/** The real seam, pure: XML -> parsed document -> flattened record. */
function record(d: Doc): NationalCapWarning {
  const flat = flattenCapAlert(parseCapDocument(doc(d)), NATIONAL_CAP_FEEDS.ar, 'ar');
  if (!flat) {
    throw new Error('fixture did not flatten');
  }
  return flat;
}

/** The (sender, identifier, sent) of every survivor, in input order. */
function survivors(docs: Doc[]): string[] {
  return filterActiveCapWarnings(docs.map(record), NOW).map(w => `${w.sender}|${w.identifier}|${w.sent}`);
}
const key = (sender: string, id: string, sent: string): string => `${sender}|${id}|${sent}`;

describe('records carry referenceIdentities', () => {
  it('flattenCapAlert parses the triple, a partial entry and a bare identifier', () => {
    const w = record({ id: 'U', msgType: 'Update', references: `${S1},X,${T0} ${S2},Y Z` });
    expect(w.references).toEqual(['X', 'Y', 'Z']);
    expect(w.referenceIdentities).toEqual([
      { sender: S1, identifier: 'X', sent: T0 },
      { sender: S2, identifier: 'Y' },
      { identifier: 'Z' }
    ]);
  });

  it('an info-less Cancel carries them too', () => {
    const w = record({ id: 'C', msgType: 'Cancel', noInfo: true, references: `${S1},X,${T0}` });
    expect(w.references).toEqual(['X']);
    expect(w.referenceIdentities).toEqual([{ sender: S1, identifier: 'X', sent: T0 }]);
  });
});

describe('references name a message, not an identifier (national CAP seam)', () => {
  it('C1: a Cancel of (S1,X,t) leaves the other issuer\'s X alive', () => {
    const out = survivors([
      { id: 'X', sender: S1 },
      { id: 'X', sender: S2 },
      { id: 'C', msgType: 'Cancel', noInfo: true, sender: S1, sent: T1, references: `${S1},X,${T0}` }
    ]);
    expect(out).toEqual([key(S2, 'X', T0)]);
  });

  it('C2: an Update that reuses the identifier retires only the message it names', () => {
    const out = survivors([
      { id: 'X', sent: T0 },
      { id: 'X', sent: T1, msgType: 'Update', references: `${S1},X,${T0}` },
      { id: 'X', sent: T2, msgType: 'Update', references: `${S1},X,${T1}` }
    ]);
    expect(out).toEqual([key(S1, 'X', T2)]);
  });

  it('C3: a single-target Cancel retires it, as a full triple and as a bare identifier', () => {
    for (const references of [`${S1},X,${T0}`, 'X']) {
      const out = survivors([
        { id: 'X' },
        { id: 'Y' },
        { id: 'C', msgType: 'Cancel', noInfo: true, sent: T1, references }
      ]);
      expect(out).toEqual([key(S1, 'Y', T0)]);
    }
  });

  it('C4: a bare reference with two candidates retires neither', () => {
    const out = survivors([
      { id: 'X', sender: S1 },
      { id: 'X', sender: S2 },
      { id: 'C', msgType: 'Cancel', noInfo: true, sent: T1, references: 'X' }
    ]);
    expect(out).toEqual([key(S1, 'X', T0), key(S2, 'X', T0)]);
  });

  it('C5: a full triple naming a message not in the set retires nothing', () => {
    const out = survivors([
      { id: 'X', sent: T0 },
      { id: 'C', msgType: 'Cancel', noInfo: true, sent: T2, references: `${S1},X,2026-12-03T23:00:00-03:00` }
    ]);
    expect(out).toEqual([key(S1, 'X', T0)]);
  });

  it('the placeholder shapes the two edited locks used now retire nothing', () => {
    // national-cap-service.test.ts G6 row: sender and sent that match no record.
    const sachet = survivors([
      { id: 'ORIGINAL', sender: 'Test-SDMA', sent: '2026-08-23T00:00:00+00:00' },
      { id: 'UPDATE', msgType: 'Update', sender: 'Test-SDMA', sent: '2026-08-24T00:00:00+00:00', references: 'sender,ORIGINAL,2026-08-23T00:00:00+00:00' }
    ]);
    expect(sachet).toEqual([
      key('Test-SDMA', 'ORIGINAL', '2026-08-23T00:00:00+00:00'),
      key('Test-SDMA', 'UPDATE', '2026-08-24T00:00:00+00:00')
    ]);
    // PAGASA row: right sender and identifier, a `sent` that is not the advisory's.
    const pagasa = survivors([
      { id: 'abc', sender: 'PAGASA-DOST', sent: '2026-08-23T00:00:00+08:00' },
      { id: 'fin', msgType: 'Update', sender: 'PAGASA-DOST', sent: '2026-08-24T00:00:00+08:00', references: 'PAGASA-DOST,abc,2026-08-20T17:31:20+08:00' }
    ]);
    expect(pagasa).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Through the service and the Argentina handler (the shipped `ar` feed)
// ---------------------------------------------------------------------------

const INDEX_URL = 'https://ssl.smn.gob.ar/CAP/AR.php';
const SSL = 'https://ssl.smn.gob.ar/feeds/CAP/xml_generados/';
const POLYGON_URL = 'https://ssl.smn.gob.ar/feeds/CAP/poligonos/aviso_1.xml';

function item(link: string): string {
  return (
    `<item><title>Aviso</title><link>${link}</link><description>Aviso.</description>` +
    `<guid>${link}</guid><pubDate>Fri, 04 Dec 2026 07:00:02 GMT</pubDate></item>`
  );
}

const CHANNEL_HEAD =
  `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel>` +
  `<title>Ultimos Avisos publicados por el Servicio Meteorologico Nacional (SMN) de Argentina</title>` +
  `<link>https://ssl.smn.gob.ar/CAP/AR.php</link>` +
  `<description>Ultimos Avisos publicados por el Servicio Meteorologico Nacional (SMN) de Argentina</description>` +
  `<language>es</language><pubDate>Fri, 04 Dec 2026 07:50:28 GMT</pubDate>`;

/** Index each document at its own URL (`url -> body`), in the given order. */
function route(docs: Array<[string, string]>, extra: Record<string, string> = {}): void {
  const indexBody = `${CHANNEL_HEAD}${docs.map(([url]) => item(url)).join('')}</channel></rss>`;
  const bodies: Record<string, string> = { ...Object.fromEntries(docs), ...extra };
  mockGet.mockImplementation((url: string) => {
    if (url === INDEX_URL) {
      return Promise.resolve({ data: indexBody, status: 200 });
    }
    const body = bodies[url];
    return body === undefined
      ? Promise.reject(new Error('unexpected URL'))
      : Promise.resolve({ data: body, status: 200 });
  });
}

function service(feed: NationalCapFeed = NATIONAL_CAP_FEEDS.ar): NationalCapService {
  return new NationalCapService({ feeds: { ar: feed }, now: () => NOW, backoffJitter: () => 0.5 });
}

async function alertsText(): Promise<string> {
  const noaa = {
    getStations: vi.fn(async () => ({ features: [] })),
    getAlerts: vi.fn(async () => ({ features: [] }))
  } as unknown as NOAAService;
  const out = await handleGetAlerts(
    POINT,
    noaa,
    { get: vi.fn(() => undefined) } as unknown as LocationStore,
    { search: vi.fn(async () => []) } as unknown as GeocodingService,
    { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
    { reverseCountry: vi.fn(async () => 'ar') } as unknown as NominatimService,
    { isKeyAvailable: vi.fn(() => false) } as unknown as GoogleWeatherService,
    service()
  );
  return out.content[0].text;
}

const polygonFetches = (): number => mockGet.mock.calls.filter(call => call[0] === POLYGON_URL).length;

describe('national CAP service and the Argentina handler', () => {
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

  const first = doc({ id: 'X', sender: S1, headline: 'Aviso-Primero' });
  const second = doc({ id: 'X', sender: S2, headline: 'Aviso-Segundo' });
  const cancelFirst = doc({ id: 'C', msgType: 'Cancel', noInfo: true, sender: S1, sent: T1, references: `${S1},X,${T0}` });
  const ALL_CLEAR = 'No active weather alerts for your location in Argentina';

  it('the second issuer\'s alert renders; the all-clear line does not', async () => {
    route([
      [`${SSL}a.xml`, first],
      [`${SSL}b.xml`, second],
      [`${SSL}c.xml`, cancelFirst]
    ]);
    const text = await alertsText();
    expect(text).toContain('Aviso-Segundo');
    expect(text).not.toContain('Aviso-Primero');
    expect(text).not.toContain(ALL_CLEAR);
  });

  it('control: with the second alert removed, the cancelled one leaves the all-clear line', async () => {
    route([
      [`${SSL}a.xml`, first],
      [`${SSL}c.xml`, cancelFirst]
    ]);
    const text = await alertsText();
    expect(text).toContain(ALL_CLEAR);
    expect(text).not.toContain('Aviso-Primero');
  });

  describe('polygon hops follow the filtered view', () => {
    const polygonDoc = `<?xml version="1.0"?><alert><identifier>L</identifier><polygon>${RING}</polygon></alert>`;
    const linkedFeed: NationalCapFeed = { ...NATIONAL_CAP_FEEDS.ar, polygonSource: 'linked-parameter' };
    const linked = doc({ id: 'L', polygonUrl: POLYGON_URL });

    it('a bare Cancel of a linked message listed at two URLs schedules no polygon fetch', async () => {
      const cancel = doc({ id: 'C', msgType: 'Cancel', noInfo: true, sent: T1, references: 'L' });
      route(
        [
          [`${SSL}l1.xml`, linked],
          [`${SSL}l2.xml`, linked],
          [`${SSL}c.xml`, cancel]
        ],
        { [POLYGON_URL]: polygonDoc }
      );
      const result = await service(linkedFeed).getWarnings('ar');
      expect(result.warnings).toEqual([]);
      expect(polygonFetches()).toBe(0);
    });

    it('a retained linked message still gets its one hop', async () => {
      route(
        [
          [`${SSL}l1.xml`, linked],
          [`${SSL}l2.xml`, linked]
        ],
        { [POLYGON_URL]: polygonDoc }
      );
      const result = await service(linkedFeed).getWarnings('ar');
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0].polygons).toHaveLength(1);
      expect(polygonFetches()).toBe(1);
    });
  });
});
