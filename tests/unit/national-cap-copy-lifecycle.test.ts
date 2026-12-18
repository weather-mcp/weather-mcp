/**
 * National CAP merges copies of one CAP message only when their lifecycle fields agree
 * (ROADMAP row 279; `.devdocs/plan-cap-copy-lifecycle-merge.md`).
 *
 * Two index URLs carry one `sender`/`identifier`/`sent` triple. Before this change the service merged
 * them first-wins (`collapseCapIdentityDuplicates`), so the first copy's `expires`, `references` and
 * `responseType` decided for both: an expired or AllClear first copy hid a live second one, and a first
 * Cancel's `references` hid the second Cancel's targets. Now `collapseAgreeingCapCopies` merges only a
 * group whose lifecycle signature agrees, and every copy of a disagreeing group stays its own record.
 *
 * Driven through the real ingestion seam (G159): the axios seam and fixture builders of
 * tests/unit/national-cap-identity-dedupe.test.ts (G70), feed `ar`, a shipped national CAP key, so the
 * handler never falls through to Google (G225). Every `expires` is anchored to the one fixed `NOW`
 * (G67): EXPIRED is before it, EXPIRES and EXPIRES_LATER after it.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'national-cap-copy-lifecycle-test';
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
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { logger } from '../../src/utils/logger.js';
import { Cache } from '../../src/utils/cache.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NationalCapFeed, NationalCapResult } from '../../src/types/cap.js';

const NOW = new Date('2026-12-04T07:50:28Z');

const INDEX_URL = 'https://ssl.smn.gob.ar/CAP/AR.php';
const SSL = 'https://ssl.smn.gob.ar/feeds/CAP/xml_generados/';
const URL_A = `${SSL}CAP_20261203090619_Tormenta_Patagonia_alertas_alertas_2.xml`;
const URL_B = `${SSL}CAP_20261203090727_Tormenta_Llanura_alertas_alertas_2.xml`;
const URL_C = `${SSL}CAP_20261203091000_Viento_Cuyo_alertas_alertas_1.xml`;
const URL_D = `${SSL}CAP_20261203091100_Lluvia_Litoral_alertas_alertas_1.xml`;

const SENDER = 'smn@smn.gob.ar';
const ID = 'urn:oid:2.49.0.1.32.0.2026.12.03.09.06.12.2';
const SENT = '2026-12-03T09:06:12-03:00';
/** Live at NOW (07:50:28Z = 04:50:28-03:00). */
const EXPIRES = '2026-12-05T20:59:59-03:00';
/** Live at NOW, later than EXPIRES. */
const EXPIRES_LATER = '2026-12-06T20:59:59-03:00';
/** Lapsed at NOW: 06:00Z. */
const EXPIRED = '2026-12-04T03:00:00-03:00';

/** Two distinct live Alerts that the Cancel copies of contract 2 name. */
const TARGET_1 = { id: 'urn:oid:2.49.0.1.32.0.2026.12.03.09.10.00.1', sent: '2026-12-03T09:10:00-03:00' };
const TARGET_2 = { id: 'urn:oid:2.49.0.1.32.0.2026.12.03.09.11.00.1', sent: '2026-12-03T09:11:00-03:00' };

/** Inside RING. */
const OVERLAP = { latitude: -38.85, longitude: -65.35 };

const RING = '-38.0,-66.0 -38.0,-64.5 -39.5,-64.5 -39.5,-66.0 -38.0,-66.0';
const RING_2 = '-40.0,-64.0 -40.0,-62.5 -41.5,-62.5 -41.5,-64.0 -40.0,-64.0';

const POLYGON_URL = 'https://ssl.smn.gob.ar/feeds/CAP/poligonos/tormenta_2.xml';
const DISTINCT_POLYGON_URL = 'https://ssl.smn.gob.ar/feeds/CAP/poligonos/inundacion_1.xml';

interface Doc {
  id?: string;
  sent?: string;
  msgType?: string;
  /** The CAP `references` text (space-separated `sender,identifier,sent` triples). */
  references?: string;
  expires?: string;
  responseType?: string;
  event?: string;
  description?: string;
  /** `<polygon>` texts; default `[RING]`. */
  rings?: string[];
  /** A linked `Polygon URL` parameter in place of inline polygons. */
  polygonUrl?: string;
}

function doc(d: Doc = {}): string {
  const area = d.polygonUrl
    ? `<parameter><valueName>Polygon URL</valueName><value>${d.polygonUrl}</value></parameter><area><areaDesc>Patagonia</areaDesc></area>`
    : `<area><areaDesc></areaDesc>${(d.rings ?? [RING]).map(r => `<polygon>${r}</polygon>`).join('')}</area>`;
  const references = d.references === undefined ? '' : `<references>${d.references}</references>`;
  const responseType = d.responseType === undefined ? '' : `<responseType>${d.responseType}</responseType>`;
  const event = d.event ?? 'Tormentas';
  return (
    `<?xml version="1.0"?>\n<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${d.id ?? ID}</identifier>` +
    `<sender>${SENDER}</sender><sent>${d.sent ?? SENT}</sent><status>Actual</status>` +
    `<msgType>${d.msgType ?? 'Alert'}</msgType><scope>Public</scope>${references}` +
    `<info><language>es-AR</language><category>Met</category><event>${event}</event>${responseType}` +
    `<urgency>Future</urgency><severity>Moderate</severity><certainty>Likely</certainty>` +
    `<expires>${d.expires ?? EXPIRES}</expires>` +
    `<senderName>Servicio Meteorologico Nacional (SMN) de Argentina</senderName><headline>${event}</headline>` +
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

/** Index the documents in the order given and serve each its body; `extra` serves other URLs. */
function routeAll(docs: Array<[string, string]>, extra: Record<string, string> = {}): void {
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

/**
 * As `routeAll`, but each `delayed` URL answers its body after its delay (fake timers), so a test
 * advances the clock to settle it.
 */
function routeAllDelayed(docs: Array<[string, string]>, delayed: Record<string, [string, number]>): void {
  const indexBody = `${CHANNEL_HEAD}${docs.map(([url]) => item(url)).join('')}</channel></rss>`;
  const bodies: Record<string, string> = Object.fromEntries(docs);
  mockGet.mockImplementation((url: string) => {
    if (url === INDEX_URL) {
      return Promise.resolve({ data: indexBody, status: 200 });
    }
    const slow = delayed[url];
    if (slow !== undefined) {
      return new Promise(resolve => setTimeout(() => resolve({ data: slow[0], status: 200 }), slow[1]));
    }
    const body = bodies[url];
    return body === undefined
      ? Promise.reject(new Error('unexpected URL'))
      : Promise.resolve({ data: body, status: 200 });
  });
}

/** The number of GETs for `url` so far. */
function gets(url: string): number {
  return mockGet.mock.calls.filter(call => call[0] === url).length;
}

/** A linked polygon document carrying one ring. */
function polygonDoc(identifier: string, ring: string): string {
  return `<?xml version="1.0"?><alert><identifier>${identifier}</identifier><polygon>${ring}</polygon></alert>`;
}

/** Feed `ar` with linked polygons, the shape SACHET uses. */
const LINKED_AR: NationalCapFeed = { ...NATIONAL_CAP_FEEDS.ar, polygonSource: 'linked-parameter' };

/** Two index URLs, A then B, carrying `first` and `second`. */
function route(first: string, second: string, extra: Record<string, string> = {}): void {
  routeAll([[URL_A, first], [URL_B, second]], extra);
}

function service(feed: NationalCapFeed = NATIONAL_CAP_FEEDS.ar): NationalCapService {
  return new NationalCapService({
    feeds: { ar: feed },
    now: () => NOW,
    backoffJitter: () => 0.5
  });
}

function stubs(): {
  noaa: NOAAService;
  store: LocationStore;
  geocoding: GeocodingService;
  meteoAlarm: MeteoAlarmService;
  geoMet: GeoMetService;
  nominatim: NominatimService;
  google: GoogleWeatherService;
} {
  return {
    noaa: {
      getStations: vi.fn(async () => ({ features: [] })),
      getAlerts: vi.fn(async () => ({ features: [] }))
    } as unknown as NOAAService,
    store: { get: vi.fn(() => undefined) } as unknown as LocationStore,
    geocoding: { search: vi.fn(async () => []) } as unknown as GeocodingService,
    meteoAlarm: { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    geoMet: { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
    nominatim: { reverseCountry: vi.fn(async () => 'ar') } as unknown as NominatimService,
    google: { isKeyAvailable: vi.fn(() => false) } as unknown as GoogleWeatherService
  };
}

async function alertsText(
  point: { latitude: number; longitude: number },
  detail?: 'summary' | 'standard' | 'full',
  nationalCap: NationalCapService = service()
): Promise<string> {
  const s = stubs();
  const out = await handleGetAlerts(
    detail === undefined ? point : { ...point, detail },
    s.noaa,
    s.store,
    s.geocoding,
    s.meteoAlarm,
    s.geoMet,
    s.nominatim,
    s.google,
    nationalCap
  );
  return out.content[0].text;
}

/** `get_weather_summary` with `include: ['alerts']` and no `detail` (its default is `summary`, G19). */
async function summaryText(point: { latitude: number; longitude: number }): Promise<string> {
  const s = stubs();
  const out = await handleGetWeatherSummary(
    { ...point, include: ['alerts'] },
    s.noaa,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    s.store,
    s.geocoding,
    s.meteoAlarm,
    s.geoMet,
    s.nominatim,
    s.google,
    service()
  );
  return out.content[0].text;
}

function count(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function quietLogsAndFixedClock(): void {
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
}

/** The two index orders of one expired and one live copy (contract 1). */
const EXPIRED_AND_LIVE: Array<[string, () => void]> = [
  [
    'expired copy first',
    () => route(doc({ expires: EXPIRED, description: 'copia vencida' }), doc({ description: 'copia vigente' }))
  ],
  [
    'live copy first',
    () => route(doc({ description: 'copia vigente' }), doc({ expires: EXPIRED, description: 'copia vencida' }))
  ]
];

/** Two live copies that disagree on `expires` only (contract 7). */
function routeDisagreeingLivePair(): void {
  route(
    doc({ description: 'copia Patagonia' }),
    doc({ expires: EXPIRES_LATER, description: 'copia Llanura' })
  );
}

const ONE_MATCHED_STANDARD = '⚠️ **1 active warning matched to your location**\n\n';
const ONE_MATCHED_COUNTS = '⚠️ **1 active warning matched to your location**\n\n**Matched to your location:** Moderate: 1\n';
const TWO_MATCHED_COUNTS = '⚠️ **2 active warnings matched to your location**\n\n**Matched to your location:** Moderate: 2\n';

describe('national CAP service: copies of one message with different lifecycle fields', () => {
  quietLogsAndFixedClock();

  describe('contract 1: one expired copy, one live copy', () => {
    for (const [label, arrange] of EXPIRED_AND_LIVE) {
      it(`${label}: the service returns the live copy`, async () => {
        arrange();
        const result = await service().getWarnings('ar');
        expect(result.warnings.map(w => [w.description, w.expires])).toEqual([['copia vigente', EXPIRES]]);
      });

      it(`${label}: get_alerts reads it as an active warning matched at the point`, async () => {
        arrange();
        const text = await alertsText(OVERLAP);
        expect(text).toContain(ONE_MATCHED_STANDARD);
        expect(count(text, '**Tormentas**')).toBe(1);
        expect(text).not.toContain('✅');
        expect(text).not.toContain('elsewhere');
      });
    }
  });

  it('contract 2: two Cancel copies with disjoint references retire both targets; neither Cancel renders', async () => {
    routeAll([
      [URL_A, doc({ msgType: 'Cancel', references: `${SENDER},${TARGET_1.id},${TARGET_1.sent}`, event: 'Cancelado' })],
      [URL_B, doc({ msgType: 'Cancel', references: `${SENDER},${TARGET_2.id},${TARGET_2.sent}`, event: 'Cancelado' })],
      [URL_C, doc({ id: TARGET_1.id, sent: TARGET_1.sent, event: 'Viento' })],
      [URL_D, doc({ id: TARGET_2.id, sent: TARGET_2.sent, event: 'Lluvia' })]
    ]);
    const result = await service().getWarnings('ar');
    expect(result.warnings).toEqual([]);

    const text = await alertsText(OVERLAP);
    expect(text).not.toContain('Viento');
    expect(text).not.toContain('Lluvia');
    expect(text).not.toContain('Cancelado');
    expect(text).toContain("*Checked against SMN Argentina's public CAP feed — no active warnings nationwide.*\n");
  });

  it('contract 2 control: with no Cancel, both targets are active', async () => {
    routeAll([
      [URL_C, doc({ id: TARGET_1.id, sent: TARGET_1.sent, event: 'Viento' })],
      [URL_D, doc({ id: TARGET_2.id, sent: TARGET_2.sent, event: 'Lluvia' })]
    ]);
    const result = await service().getWarnings('ar');
    expect(result.warnings.map(w => w.event)).toEqual(['Viento', 'Lluvia']);
  });

  describe('contract 3: one copy with responseType AllClear, one without', () => {
    const orders: Array<[string, () => void]> = [
      [
        'AllClear copy first',
        () => route(doc({ responseType: 'AllClear', description: 'copia fin' }), doc({ description: 'copia vigente' }))
      ],
      [
        'AllClear copy second',
        () => route(doc({ description: 'copia vigente' }), doc({ responseType: 'AllClear', description: 'copia fin' }))
      ]
    ];
    for (const [label, arrange] of orders) {
      it(`${label}: the copy without AllClear stays active and matched at the point`, async () => {
        arrange();
        const result = await service().getWarnings('ar');
        expect(result.warnings.map(w => w.description)).toEqual(['copia vigente']);

        const text = await alertsText(OVERLAP);
        expect(text).toContain(ONE_MATCHED_STANDARD);
        expect(text).not.toContain('✅');
      });
    }
  });

  it('contract 4: an agreeing pair with different rings still becomes one record with both rings', async () => {
    route(doc({ description: 'copia Patagonia' }), doc({ rings: [RING_2], description: 'copia Llanura' }));
    const result = await service().getWarnings('ar');
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].description).toBe('copia Patagonia');
    expect(result.warnings[0].polygons).toHaveLength(2);
    expect(result.warnings[0].polygonUnavailable).toBeUndefined();
  });

  it('contract 5: a disagreeing live pair linking one polygon fetches it once; both copies get its rings', async () => {
    route(
      doc({ polygonUrl: POLYGON_URL }),
      doc({ polygonUrl: POLYGON_URL, expires: EXPIRES_LATER }),
      { [POLYGON_URL]: polygonDoc(ID, RING) }
    );
    const result = await service(LINKED_AR).getWarnings('ar');

    expect(gets(POLYGON_URL)).toBe(1);
    expect(result.warnings.map(w => w.expires)).toEqual([EXPIRES, EXPIRES_LATER]);
    for (const warning of result.warnings) {
      expect(warning.polygons).toHaveLength(1);
      expect(warning.polygonUnavailable).toBeUndefined();
    }
    // Each copy holds its own ring array, never the representative's.
    expect(result.warnings[0].polygons[0]).not.toBe(result.warnings[1].polygons[0]);
    expect(result.polygonUnavailableCount).toBe(0);
  });

  it('contract 5: a failed shared polygon marks every copy geometry-unavailable, from one GET', async () => {
    route(
      doc({ polygonUrl: POLYGON_URL }),
      doc({ polygonUrl: POLYGON_URL, expires: EXPIRES_LATER })
    );
    const result = await service(LINKED_AR).getWarnings('ar');

    expect(gets(POLYGON_URL)).toBe(1);
    expect(result.warnings.map(w => [w.polygons.length, w.polygonUnavailable])).toEqual([
      [0, true],
      [0, true]
    ]);
    expect(result.polygonUnavailableCount).toBe(2);
  });

  it('contract 5: many disagreeing copies of a slow shared polygon leave time for a distinct fast-linked warning', async () => {
    // 30 live copies of one message, each with its own expiry, all linking one polygon that takes
    // 9.9 s (inside the 10 s request ceiling). One GET per copy at fan-out 6 would start the
    // distinct warning's polygon at about 49.5 s, after the 40 s refresh deadline.
    const copies: Array<[string, string]> = Array.from({ length: 30 }, (_, i) => [
      `${SSL}CAP_copia_${i}.xml`,
      doc({ polygonUrl: POLYGON_URL, expires: `2026-12-05T20:${String(i).padStart(2, '0')}:00-03:00` })
    ]);
    const distinct = doc({ id: TARGET_1.id, sent: TARGET_1.sent, event: 'Inundación', polygonUrl: DISTINCT_POLYGON_URL });
    routeAllDelayed([...copies, [URL_D, distinct]], {
      [POLYGON_URL]: [polygonDoc(ID, RING), 9_900],
      [DISTINCT_POLYGON_URL]: [polygonDoc(TARGET_1.id, RING), 1_000]
    });

    const pending = service(LINKED_AR).getWarnings('ar');
    await vi.advanceTimersByTimeAsync(41_000);
    const result = await pending;

    expect(gets(POLYGON_URL)).toBe(1);
    expect(gets(DISTINCT_POLYGON_URL)).toBe(1);
    expect(result.warnings).toHaveLength(31);
    const target = result.warnings.find(w => w.event === 'Inundación');
    expect(target?.polygons).toHaveLength(1);
    expect(target?.polygonUnavailable).toBeUndefined();
    for (const warning of result.warnings) {
      expect(warning.polygons).toHaveLength(1);
    }
    expect(result.polygonUnavailableCount).toBe(0);
    expect(result.documentOutcomes?.unsettled).toBe(0);

    // The rendered answer: every warning matched at the point, no geometry disclosure.
    const textPending = alertsText(OVERLAP, 'standard', service(LINKED_AR));
    await vi.advanceTimersByTimeAsync(41_000);
    const text = await textPending;
    expect(text).toContain('⚠️ **31 active warnings matched to your location**');
    expect(text).not.toContain('no usable area geometry');
    expect(text).not.toContain('could not be loaded or parsed');
  });

  it('contract 6: the unavailable count and document outcomes match a byte-identical pair', async () => {
    const outcomes = (r: NationalCapResult) => ({
      unavailableCount: r.unavailableCount,
      documentOutcomes: r.documentOutcomes
    });

    route(doc(), doc());
    const identical = outcomes(await service().getWarnings('ar'));

    for (const [, arrange] of EXPIRED_AND_LIVE) {
      mockGet.mockReset();
      arrange();
      expect(outcomes(await service().getWarnings('ar'))).toEqual(identical);
    }
    expect(identical).toEqual({
      unavailableCount: 0,
      documentOutcomes: { loaded: 2, unusable: 0, refused: 0, unreachable: 0, unsettled: 0 }
    });
  });

  it('contract 7: a disagreeing pair, both live, returns both copies in index order', async () => {
    routeDisagreeingLivePair();
    const result = await service().getWarnings('ar');
    expect(result.warnings.map(w => [w.description, w.expires])).toEqual([
      ['copia Patagonia', EXPIRES],
      ['copia Llanura', EXPIRES_LATER]
    ]);
  });

  it('a linked warning an expired Update suppressed at refresh reads geometry-unavailable on a warm read', async () => {
    // The Update names TARGET_1 and expires one minute after NOW. At the cold read the target is
    // superseded, so it skips the polygon stage. One minute and one millisecond later, inside the
    // list TTL, the Update has lapsed and the target is active again, with no rings.
    const updateExpires = '2026-12-04T04:51:28-03:00';
    routeAll([
      [
        URL_A,
        doc({
          msgType: 'Update',
          references: `${SENDER},${TARGET_1.id},${TARGET_1.sent}`,
          expires: updateExpires,
          event: 'Actualización'
        })
      ],
      [URL_C, doc({ id: TARGET_1.id, sent: TARGET_1.sent, event: 'Inundación', polygonUrl: DISTINCT_POLYGON_URL })]
    ]);
    let clock = NOW;
    const svc = new NationalCapService({ feeds: { ar: LINKED_AR }, now: () => clock, backoffJitter: () => 0.5 });

    const cold = await svc.getWarnings('ar');
    expect(cold.warnings.map(w => w.event)).toEqual(['Actualización']);
    expect(gets(DISTINCT_POLYGON_URL)).toBe(0);

    clock = new Date(Date.parse(updateExpires) + 1);
    const warm = await svc.getWarnings('ar');
    expect(gets(INDEX_URL)).toBe(1);
    expect(gets(DISTINCT_POLYGON_URL)).toBe(0);
    expect(warm.warnings.map(w => [w.event, w.polygons.length, w.polygonUnavailable])).toEqual([
      ['Inundación', 0, true]
    ]);
    expect(warm.polygonUnavailableCount).toBe(1);

    // The flag is on the returned copy, never on the cached record.
    const cache = (svc as unknown as { cache: Cache }).cache;
    const cached = cache.get(Cache.generateKey('nationalcap', 'list', 'ar')) as {
      warnings: Array<{ event: string; polygonUnavailable?: boolean }>;
    };
    expect(cached.warnings.find(w => w.event === 'Inundación')?.polygonUnavailable).toBeUndefined();

    // The rendered disclosure on the same warm cache.
    const text = await alertsText(OVERLAP, 'standard', svc);
    expect(gets(INDEX_URL)).toBe(1);
    expect(text).toContain('Inundación');
    expect(text).toContain('Area geometry for 1 alert could not be loaded or parsed');
  });
});

describe('contract 8: the summary views (get_alerts detail "summary", get_weather_summary default)', () => {
  quietLogsAndFixedClock();

  for (const [label, arrange] of EXPIRED_AND_LIVE) {
    it(`contract 1, ${label}: get_alerts at detail "summary" counts one matched warning`, async () => {
      arrange();
      const text = await alertsText(OVERLAP, 'summary');
      expect(text).toContain(ONE_MATCHED_COUNTS);
      expect(text).not.toContain('✅');
    });

    it(`contract 1, ${label}: get_weather_summary counts one matched warning`, async () => {
      arrange();
      const text = await summaryText(OVERLAP);
      expect(text).toContain('Weather Alerts — Argentina');
      expect(text).toContain(ONE_MATCHED_COUNTS);
      expect(text).not.toContain('✅');
    });
  }

  it('contract 7: get_alerts at detail "summary" counts the disagreeing pair twice (the accepted duplicate)', async () => {
    routeDisagreeingLivePair();
    const text = await alertsText(OVERLAP, 'summary');
    expect(text).toContain(TWO_MATCHED_COUNTS);
  });

  it('contract 7: get_weather_summary counts the disagreeing pair twice (the accepted duplicate)', async () => {
    routeDisagreeingLivePair();
    const text = await summaryText(OVERLAP);
    expect(text).toContain('Weather Alerts — Argentina');
    expect(text).toContain(TWO_MATCHED_COUNTS);
  });
});
