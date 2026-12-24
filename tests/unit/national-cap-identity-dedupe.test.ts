/**
 * One CAP message listed at two index URLs counts and renders once (diff review codex-AR-1).
 *
 * SMN Argentina lists the same CAP message under two RSS URLs (live pairs d5/d10, d6/d9, d7/d8 of
 * 2026-12-04: equal sender, identifier and sent, byte-equal polygons). The index identity is the URL,
 * so both documents loaded and a point inside the polygon read "2 active warnings" for one warning.
 * `collapseEqualCapCopies` (`src/utils/capActiveFilter.ts`) merges copies with the exact CAP identity
 * triple and an equal signature; the service runs it once per assembly, keeping the copy at the lower
 * index position.
 *
 * Fixtures follow tests/unit/national-cap-argentina-feed.test.ts (the same axios seam, G70), anchored
 * to the probe instant (G67). Identifiers, sent times and the shared ring are the live d7/d8 pair's
 * shape; `expires` is synthetic (the live one had lapsed by the probe instant).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'national-cap-identity-dedupe-test';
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
import { collapseEqualCapCopies, mergeCapAreas } from '../../src/utils/capActiveFilter.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { CapIdentityFields } from '../../src/utils/capActiveFilter.js';
import type { NationalCapFeed } from '../../src/types/cap.js';

const NOW = new Date('2026-12-04T07:50:28Z');

const INDEX_URL = 'https://ssl.smn.gob.ar/CAP/AR.php';
const SSL = 'https://ssl.smn.gob.ar/feeds/CAP/xml_generados/';
const URL_PATAGONIA = `${SSL}CAP_20261203090619_Tormenta_Patagonia_alertas_alertas_2.xml`;
const URL_LLANURA = `${SSL}CAP_20261203090727_Tormenta_Llanura_alertas_alertas_2.xml`;

const SENDER = 'smn@smn.gob.ar';
const ID = 'urn:oid:2.49.0.1.32.0.2026.12.03.09.06.12.2';
const SENT = '2026-12-03T09:06:12-03:00';
const EXPIRES = '2026-12-05T20:59:59-03:00';

/** Inside the shared ring: the review's reproduction point. */
const OVERLAP = { latitude: -38.85, longitude: -65.35 };
/** Outside the ring: Buenos Aires. */
const ELSEWHERE = { latitude: -34.6037, longitude: -58.3816 };

const RING = '-38.0,-66.0 -38.0,-64.5 -39.5,-64.5 -39.5,-66.0 -38.0,-66.0';
/** A second ring, apart from RING (synthetic: the live pairs were byte-equal). */
const RING_2 = '-40.0,-64.0 -40.0,-62.5 -41.5,-62.5 -41.5,-64.0 -40.0,-64.0';
/** Inside RING_2 only. */
const ONLY_SECOND = { latitude: -40.75, longitude: -63.25 };

const POLYGON_URL = 'https://ssl.smn.gob.ar/feeds/CAP/poligonos/tormenta_2.xml';

interface Doc {
  sender?: string;
  id?: string;
  sent?: string;
  description?: string;
  senderName?: string;
  /** `<polygon>` texts; default `[RING]`. */
  rings?: string[];
  /** A linked `Polygon URL` parameter in place of inline polygons. */
  polygonUrl?: string;
}

function doc(d: Doc = {}): string {
  const sender = d.sender ?? SENDER;
  const sent = d.sent === undefined ? `<sent>${SENT}</sent>` : d.sent === '' ? '' : `<sent>${d.sent}</sent>`;
  const area = d.polygonUrl
    ? `<parameter><valueName>Polygon URL</valueName><value>${d.polygonUrl}</value></parameter><area><areaDesc>Patagonia</areaDesc></area>`
    : `<area><areaDesc></areaDesc>${(d.rings ?? [RING]).map(r => `<polygon>${r}</polygon>`).join('')}</area>`;
  return (
    `<?xml version="1.0"?>\n<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${d.id ?? ID}</identifier>` +
    `<sender>${sender}</sender>${sent}<status>Actual</status><msgType>Alert</msgType><scope>Public</scope>` +
    `<info><language>es-AR</language><category>Met</category><event>Tormentas</event><urgency>Future</urgency>` +
    `<severity>Moderate</severity><certainty>Likely</certainty><expires>${EXPIRES}</expires>` +
    `<senderName>${d.senderName ?? 'Servicio Meteorologico Nacional (SMN) de Argentina'}</senderName><headline>Tormentas</headline>` +
    `<description>${d.description ?? 'Tormentas fuertes.'}</description><instruction>Evitá salir.</instruction>` +
    `${area}</info></alert>`
  );
}

function item(link: string): string {
  return (
    `<item><title>Tormenta</title><link>${link}</link><description>Tormenta.</description>` +
    `<guid>${link}</guid><pubDate>Fri, 04 Dec 2026 07:00:02 GMT</pubDate></item>`
  );
}

const CHANNEL_HEAD =
  `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel>` +
  `<title>Ultimos Avisos publicados por el Servicio Meteorologico Nacional (SMN) de Argentina</title>` +
  `<link>https://ssl.smn.gob.ar/CAP/AR.php</link>` +
  `<description>Ultimos Avisos publicados por el Servicio Meteorologico Nacional (SMN) de Argentina</description>` +
  `<language>es</language><pubDate>Fri, 04 Dec 2026 07:50:28 GMT</pubDate>`;

/** Index the two URLs (Patagonia first) and serve each its document. */
function route(patagonia: string, llanura: string, extra: Record<string, string> = {}): void {
  const indexBody = `${CHANNEL_HEAD}${item(URL_PATAGONIA)}${item(URL_LLANURA)}</channel></rss>`;
  const docs: Record<string, string> = { [URL_PATAGONIA]: patagonia, [URL_LLANURA]: llanura, ...extra };
  mockGet.mockImplementation((url: string) => {
    if (url === INDEX_URL) {
      return Promise.resolve({ data: indexBody, status: 200 });
    }
    const body = docs[url];
    return body === undefined
      ? Promise.reject(new Error('unexpected URL'))
      : Promise.resolve({ data: body, status: 200 });
  });
}

function service(feed: NationalCapFeed = NATIONAL_CAP_FEEDS.ar): NationalCapService {
  return new NationalCapService({
    feeds: { ar: feed },
    now: () => NOW,
    backoffJitter: () => 0.5
  });
}

async function alertsText(point: { latitude: number; longitude: number }): Promise<string> {
  const noaa = {
    getStations: vi.fn(async () => ({ features: [] })),
    getAlerts: vi.fn(async () => ({ features: [] }))
  } as unknown as NOAAService;
  const out = await handleGetAlerts(
    point,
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

function count(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

const keepFirst = <T,>(merged: T): T => merged;

/** Every record has the same signature, so only the identity key decides what merges. */
function collapseByIdentity<T extends CapIdentityFields>(warnings: T[], merge: (merged: T, next: T) => T): T[] {
  return collapseEqualCapCopies(warnings, merge, () => 'same');
}

describe('collapseEqualCapCopies: the identity key (pure)', () => {
  const base = { identifier: ID, sender: SENDER, sent: SENT };

  it('one triple at two positions → one record, at the first position', () => {
    const first = { ...base, tag: 'first' };
    const other = { identifier: 'other', sender: SENDER, sent: SENT, tag: 'other' };
    const second = { ...base, tag: 'second' };
    expect(collapseByIdentity([first, other, second], keepFirst)).toEqual([first, other]);
  });

  it('merges in array order: merge(merged so far, next copy)', () => {
    const copies = ['a', 'b', 'c'].map(tag => ({ ...base, tag }));
    const out = collapseByIdentity(copies, (merged, next) => ({ ...merged, tag: merged.tag + next.tag }));
    expect(out).toEqual([{ ...base, tag: 'abc' }]);
  });

  it('same identifier, different sent → two (an update chain is the lifecycle filter\'s job)', () => {
    const later = { ...base, sent: '2026-12-04T04:30:00-03:00' };
    expect(collapseByIdentity([base, later], keepFirst)).toHaveLength(2);
  });

  it('same identifier, different sender → two', () => {
    expect(collapseByIdentity([base, { ...base, sender: 'other@example.org' }], keepFirst)).toHaveLength(2);
  });

  it('a record missing sent, sender or identifier is never merged', () => {
    const noSent = { identifier: ID, sender: SENDER };
    const noSender = { identifier: ID, sent: SENT };
    const emptySent = { ...base, sent: '' };
    const emptyIdentifier = { ...base, identifier: '' };
    const emptySender = { ...base, sender: '' };
    expect(collapseByIdentity([noSent, { ...noSent }], keepFirst)).toHaveLength(2);
    expect(collapseByIdentity([noSender, { ...noSender }], keepFirst)).toHaveLength(2);
    expect(collapseByIdentity([emptySent, { ...emptySent }], keepFirst)).toHaveLength(2);
    expect(collapseByIdentity([emptySender, { ...emptySender }], keepFirst)).toHaveLength(2);
    expect(collapseByIdentity([emptyIdentifier, { ...emptyIdentifier }], keepFirst)).toHaveLength(2);
  });

  it('the key is injective: delimiters inside a field do not collide', () => {
    const a = { identifier: 'b,c', sender: 'a', sent: 'd' };
    const b = { identifier: 'c', sender: 'a,b', sent: 'd' };
    expect(collapseByIdentity([a, b], keepFirst)).toHaveLength(2);
  });
});

describe('mergeCapAreas (pure)', () => {
  type Rec = {
    description: string;
    areaDesc: string[];
    polygons: Array<Array<[number, number]>>;
    polygonUnavailable?: boolean;
    geometryTrimmed?: boolean;
    ringsDropped?: number;
  };
  const ringA: Array<[number, number]> = [[0, 0], [0, 1], [1, 1], [0, 0]];
  const ringB: Array<[number, number]> = [[5, 5], [5, 6], [6, 6], [5, 5]];
  const rec = (overrides: Partial<Rec> = {}): Rec => ({
    description: 'first',
    areaDesc: ['Norte'],
    polygons: [ringA],
    ...overrides
  });

  it('keeps the first copy\'s record and unions both copies\' rings and areas', () => {
    const merged = mergeCapAreas(rec(), rec({ description: 'second', areaDesc: ['Norte', 'Sur'], polygons: [ringB] }));
    expect(merged.description).toBe('first');
    expect(merged.polygons).toEqual([ringA, ringB]);
    expect(merged.areaDesc).toEqual(['Norte', 'Sur']);
  });

  it('identical rings give one ring', () => {
    expect(mergeCapAreas(rec(), rec({ polygons: [[...ringA]] })).polygons).toEqual([ringA]);
  });

  it('an incomplete-geometry flag on either copy carries to the merge', () => {
    const flagged = rec({ polygons: [], polygonUnavailable: true, geometryTrimmed: true, ringsDropped: 2 });
    for (const merged of [mergeCapAreas(rec(), flagged), mergeCapAreas(flagged, rec())]) {
      expect(merged.polygonUnavailable).toBe(true);
      expect(merged.geometryTrimmed).toBe(true);
      expect(merged.ringsDropped).toBe(2);
      expect(merged.polygons).toEqual([ringA]);
    }
    const clean = mergeCapAreas(rec(), rec());
    expect(clean.polygonUnavailable).toBeUndefined();
    expect(clean.geometryTrimmed).toBeUndefined();
    expect(clean.ringsDropped).toBeUndefined();
  });

  it('never mutates either input', () => {
    const first = rec();
    const second = rec({ polygons: [ringB], polygonUnavailable: true });
    mergeCapAreas(first, second);
    expect(first).toEqual(rec());
    expect(second.polygons).toEqual([ringB]);
  });
});

describe('national CAP service: one CAP message at two index URLs', () => {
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

  it('returns one warning, the copy at the lower index position; the dropped copy is not unavailable', async () => {
    // Equal text makes them copies; `senderName` is not compared, so it shows which copy stays.
    route(doc({ senderName: 'copia Patagonia' }), doc({ senderName: 'copia Llanura' }));
    const result = await service().getWarnings('ar');

    expect(mockGet.mock.calls.map(call => call[0] as string)).toEqual(
      expect.arrayContaining([URL_PATAGONIA, URL_LLANURA])
    );
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].senderName).toBe('copia Patagonia');
    expect(result.warnings[0].sender).toBe(SENDER);
    expect(result.unavailableCount).toBe(0);
  });

  it('copies with different rings merge into one warning carrying both rings', async () => {
    route(doc(), doc({ rings: [RING_2] }));
    const result = await service().getWarnings('ar');
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].polygons).toHaveLength(2);
    expect(result.warnings[0].polygonUnavailable).toBeUndefined();
  });

  it('byte-equal rings merge into one ring', async () => {
    route(doc(), doc());
    const result = await service().getWarnings('ar');
    expect(result.warnings[0].polygons).toHaveLength(1);
  });

  it('a copy with incomplete geometry flags the merged warning', async () => {
    route(doc(), doc({ rings: [RING_2, 'not a ring'] }));
    const result = await service().getWarnings('ar');
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].polygons).toHaveLength(2);
    expect(result.warnings[0].polygonUnavailable).toBe(true);
    expect(result.polygonUnavailableCount).toBe(1);
  });

  it('a linked polygon shared by both copies is fetched once', async () => {
    const polygonDoc = `<?xml version="1.0"?><alert><identifier>${ID}</identifier><polygon>${RING}</polygon></alert>`;
    route(doc({ polygonUrl: POLYGON_URL }), doc({ polygonUrl: POLYGON_URL }), { [POLYGON_URL]: polygonDoc });
    const result = await service({ ...NATIONAL_CAP_FEEDS.ar, polygonSource: 'linked-parameter' }).getWarnings('ar');

    expect(mockGet.mock.calls.filter(call => call[0] === POLYGON_URL)).toHaveLength(1);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].polygons).toHaveLength(1);
    expect(result.warnings[0].polygonUnavailable).toBeUndefined();
  });

  it('the same identifier with a different sent stays two warnings', async () => {
    route(doc(), doc({ sent: '2026-12-04T04:30:00-03:00' }));
    const result = await service().getWarnings('ar');
    expect(result.warnings).toHaveLength(2);
  });

  it('the same identifier with a different sender stays two warnings', async () => {
    route(doc(), doc({ sender: 'otro@smn.gob.ar' }));
    const result = await service().getWarnings('ar');
    expect(result.warnings).toHaveLength(2);
  });

  it('documents with no sent are never merged', async () => {
    route(doc({ sent: '' }), doc({ sent: '' }));
    const result = await service().getWarnings('ar');
    expect(result.warnings).toHaveLength(2);
  });

  it('a cached list read serves the collapsed set too', async () => {
    route(doc(), doc());
    const capService = service();
    await capService.getWarnings('ar');
    const again = await capService.getWarnings('ar');
    expect(again.warnings).toHaveLength(1);
  });
});

describe('get_alerts end to end: Argentina, one message at two URLs', () => {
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

  it('a point inside the shared polygon reads one matched warning, rendered once', async () => {
    route(doc(), doc());
    const text = await alertsText(OVERLAP);

    expect(text).toContain('1 active warning matched to your location');
    expect(text).not.toContain('2 active warnings');
    expect(count(text, '**Tormentas**')).toBe(1);
  });

  it('a point inside only the second copy\'s ring is matched', async () => {
    route(doc(), doc({ rings: [RING_2] }));
    const text = await alertsText(ONLY_SECOND);

    expect(text).toContain('1 active warning matched to your location');
    expect(text).not.toContain('elsewhere');
  });

  it('a point outside it counts the message once elsewhere', async () => {
    route(doc(), doc());
    const text = await alertsText(ELSEWHERE);

    expect(text).toContain('1 active warning elsewhere in');
    expect(text).not.toContain('2 active warnings');
  });
});
