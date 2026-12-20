/**
 * National CAP records that share one `sender`, `identifier`, `sent` triple, from XML through the
 * service, `get_alerts` and `get_weather_summary`.
 *
 * SMN Argentina gave one triple to three warnings on 2026-12-20: rain in Patagonia, wind in
 * Patagonia and wind in the Cordillera. They were merged, so a place under a wind warning read the
 * rain warning. It also lists one warning twice, with different `references` and one garbled
 * `senderName`, and those two must stay one warning. A `Cancel` that names the shared triple does
 * not say which warning it means, so it ends none of them.
 *
 * The axios seam is the one of national-cap-copy-lifecycle.test.ts (G70), on the shipped feed key
 * `ar` (G225). Every `expires` is anchored to the one fixed `NOW` (G67). The texts are synthetic.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'national-cap-shared-identity-test';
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

const NOW = new Date('2026-12-20T06:25:00Z');

const INDEX_URL = 'https://ssl.smn.gob.ar/CAP/AR.php';
const SSL = 'https://ssl.smn.gob.ar/feeds/CAP/xml_generados/';

const SENDER = 'smn@smn.gob.ar';
const ID = 'urn:oid:2.49.0.1.32.0.2026.12.19.21.31.14.1';
const SENT = '2026-12-19T21:31:14-03:00';
const OLD_1 = { id: 'urn:oid:2.49.0.1.32.0.2026.12.19.09.00.00.1', sent: '2026-12-19T09:00:00-03:00' };
const OLD_2 = { id: 'urn:oid:2.49.0.1.32.0.2026.12.19.09.00.00.2', sent: '2026-12-19T09:00:00-03:00' };

/** Three overlapping squares, each with a first vertex of its own. */
const RING_RAIN = '-40,-70 -40,-66 -44,-66 -44,-70 -40,-70';
const RING_WIND_90 = '-42,-72 -42,-68 -46,-68 -46,-72 -42,-72';
const RING_WIND_80 = '-41,-71 -41,-67 -43,-67 -43,-71 -41,-71';
const IN_ALL = { latitude: -42.5, longitude: -69 };
const ONLY_WIND_90 = { latitude: -45.5, longitude: -71 };
const ONLY_WIND_80 = { latitude: -41.5, longitude: -70.5 };
/** Buenos Aires: in no ring. */
const OUTSIDE = { latitude: -34.6037, longitude: -58.3816 };

interface Doc {
  id: string;
  sent: string;
  msgType: string;
  /** The CAP `references` text; `undefined` leaves the element out. */
  references: string | undefined;
  event: string;
  description: string;
  senderName: string;
  areaDesc: string;
  /** `<polygon>` texts; empty for a warning with only an area text. */
  rings: string[];
  /** A linked `Polygon URL` parameter beside the area; absent for an inline document. */
  polygonUrl?: string;
}

const RAIN: Doc = {
  id: ID,
  sent: SENT,
  msgType: 'Alert',
  references: undefined,
  event: 'Lluvias',
  description: 'Lluvias persistentes en la zona.',
  senderName: 'Servicio Meteorologico Nacional',
  areaDesc: 'Patagonia',
  rings: [RING_RAIN]
};
const WIND_90: Doc = {
  ...RAIN,
  event: 'Viento',
  description: 'Ráfagas de más de 90 km/h.',
  rings: [RING_WIND_90]
};
const WIND_80: Doc = { ...WIND_90, description: 'Ráfagas de más de 80 km/h.', rings: [RING_WIND_80] };

function xml(d: Doc): string {
  const references = d.references === undefined ? '' : `<references>${d.references}</references>`;
  const polygons = d.rings.map(ring => `<polygon>${ring}</polygon>`).join('');
  const link =
    d.polygonUrl === undefined
      ? ''
      : `<parameter><valueName>Polygon URL</valueName><value>${d.polygonUrl}</value></parameter>`;
  return (
    `<?xml version="1.0"?>\n<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${d.id}</identifier>` +
    `<sender>${SENDER}</sender><sent>${d.sent}</sent><status>Actual</status><msgType>${d.msgType}</msgType>` +
    `<scope>Public</scope>${references}<info><language>es-AR</language><category>Met</category>` +
    `<event>${d.event}</event><urgency>Future</urgency><severity>Moderate</severity><certainty>Likely</certainty>` +
    `<onset>2026-12-20T00:00:00-03:00</onset><expires>2026-12-22T00:00:00-03:00</expires>` +
    `<senderName>${d.senderName}</senderName><headline>${d.event}</headline><description>${d.description}</description>` +
    `<instruction>Evitá salir.</instruction>${link}<area><areaDesc>${d.areaDesc}</areaDesc>${polygons}</area></info></alert>`
  );
}

/** Index the documents in the order given, each at its own URL. */
function route(...docs: Doc[]): void {
  routeWith({}, ...docs);
}

/** As `route`, and also serve the bodies of `extra`, which the index does not list. */
function routeWith(extra: Record<string, string>, ...docs: Doc[]): void {
  const bodies = new Map(docs.map((d, i) => [`${SSL}CAP_${i}.xml`, xml(d)]));
  const items = [...bodies.keys()]
    .map(
      link =>
        `<item><title>Aviso</title><link>${link}</link><description>Aviso.</description>` +
        `<guid>${link}</guid><pubDate>Sun, 20 Dec 2026 06:00:00 GMT</pubDate></item>`
    )
    .join('');
  bodies.set(
    INDEX_URL,
    `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>Avisos</title>` +
      `<link>${INDEX_URL}</link><description>Avisos</description><language>es</language>` +
      `<pubDate>Sun, 20 Dec 2026 06:20:00 GMT</pubDate>${items}</channel></rss>`
  );
  for (const [url, body] of Object.entries(extra)) {
    bodies.set(url, body);
  }
  mockGet.mockImplementation((url: string) => {
    const data = bodies.get(url);
    return data === undefined
      ? Promise.reject(new Error('unexpected URL'))
      : Promise.resolve({ data, status: 200 });
  });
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

interface Point {
  latitude: number;
  longitude: number;
}

async function alertsText(point: Point, detail: 'standard' | 'full'): Promise<string> {
  const s = stubs();
  const out = await handleGetAlerts(
    { ...point, detail },
    s.noaa,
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

/** `get_weather_summary` with the alerts section only, at its own default detail (counts, G19). */
async function summaryText(point: Point): Promise<string> {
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

const reference = (target: { id: string; sent: string }): string => `${SENDER},${target.id},${target.sent}`;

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

describe('three warnings with one triple, equal lifecycle fields and different text', () => {
  beforeEach(() => route(RAIN, WIND_90, WIND_80));

  it('the service returns all three in index order, each with its own ring', async () => {
    const { warnings, unavailableCount } = await service().getWarnings('ar');
    expect(warnings.map(w => [w.event, w.description, w.polygons.map(ring => ring[0])])).toEqual([
      ['Lluvias', RAIN.description, [[-40, -70]]],
      ['Viento', WIND_90.description, [[-42, -72]]],
      ['Viento', WIND_80.description, [[-41, -71]]]
    ]);
    expect(new Set(warnings.map(w => `${w.sender},${w.identifier},${w.sent}`)).size).toBe(1);
    expect(unavailableCount).toBe(0);
  });

  it('a point in the second one only reads that warning, with its own text', async () => {
    const text = await alertsText(ONLY_WIND_90, 'full');
    expect(text).toContain('⚠️ **1 active warning matched to your location**');
    expect(text).toContain('**Viento**');
    expect(text).toContain(WIND_90.description);
    expect(text).not.toContain('Lluvias');
    expect(text).not.toContain(WIND_80.description);
    expect(await summaryText(ONLY_WIND_90)).toContain('⚠️ **1 active warning matched to your location**');
  });

  it('a point in the third one only reads that one, which has the event of the second', async () => {
    const text = await alertsText(ONLY_WIND_80, 'full');
    expect(text).toContain('⚠️ **1 active warning matched to your location**');
    expect(text).toContain(WIND_80.description);
    expect(text).not.toContain(WIND_90.description);
    expect(text).not.toContain('Lluvias');
  });

  it('a point in all three counts three', async () => {
    const text = await alertsText(IN_ALL, 'full');
    expect(text).toContain('⚠️ **3 active warnings matched to your location**');
    for (const { description } of [RAIN, WIND_90, WIND_80]) {
      expect(text).toContain(description);
    }
    expect(await summaryText(IN_ALL)).toContain('⚠️ **3 active warnings matched to your location**');
  });
});

it('two warnings with one triple and one event stay two when only the description differs', async () => {
  route(WIND_90, WIND_80);
  const { warnings } = await service().getWarnings('ar');
  expect(warnings.map(w => w.description)).toEqual([WIND_90.description, WIND_80.description]);
});

describe('one warning listed twice, with other references and a garbled senderName', () => {
  const FIRST: Doc = { ...WIND_90, msgType: 'Update', references: reference(OLD_1) };
  const SECOND: Doc = { ...FIRST, references: reference(OLD_2), senderName: 'Servicio Meteorol\u00c3 Nacional' };
  const TARGET_1: Doc = { ...RAIN, ...OLD_1, event: 'Nevadas' };
  const TARGET_2: Doc = { ...RAIN, ...OLD_2, event: 'Tormentas' };

  it('is one warning, counted once, with the first copy\'s senderName', async () => {
    route(FIRST, SECOND);
    const { warnings } = await service().getWarnings('ar');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].senderName).toBe(FIRST.senderName);

    const text = await alertsText(ONLY_WIND_90, 'standard');
    expect(text).toContain('⚠️ **1 active warning matched to your location**');
    expect(text.split('**Viento**')).toHaveLength(2);
    expect(await summaryText(ONLY_WIND_90)).toContain('⚠️ **1 active warning matched to your location**');
  });

  it('retires what either copy named', async () => {
    route(FIRST, SECOND, TARGET_1, TARGET_2);
    const { warnings } = await service().getWarnings('ar');
    expect(warnings.map(w => w.event)).toEqual(['Viento']);
  });

  it('control: without it, both targets are in force', async () => {
    route(TARGET_1, TARGET_2);
    const { warnings } = await service().getWarnings('ar');
    expect(warnings.map(w => w.event)).toEqual(['Nevadas', 'Tormentas']);
  });

  it('the unavailable count and the document outcomes are those of a byte-equal pair', async () => {
    const outcomes = ({ unavailableCount, documentOutcomes }: NationalCapResult) => ({
      unavailableCount,
      documentOutcomes
    });
    const expected = {
      unavailableCount: 0,
      documentOutcomes: { loaded: 2, unusable: 0, refused: 0, unreachable: 0, unsettled: 0 }
    };
    route(FIRST, FIRST);
    expect(outcomes(await service().getWarnings('ar'))).toEqual(expected);
    route(FIRST, SECOND);
    expect(outcomes(await service().getWarnings('ar'))).toEqual(expected);
  });
});

describe('two equal copies and a different warning, all with one triple', () => {
  const COPY_1: Doc = { ...WIND_90, msgType: 'Update', references: reference(OLD_1) };
  const COPY_2: Doc = { ...COPY_1, references: reference(OLD_2) };
  const CANCEL: Doc = { ...RAIN, id: `${ID}.cancel`, msgType: 'Cancel', references: reference(RAIN), event: 'Cancelado' };

  for (const [label, docs, events] of [
    ['first', [RAIN, COPY_1, COPY_2], ['Lluvias', 'Viento']],
    ['between', [COPY_1, RAIN, COPY_2], ['Viento', 'Lluvias']],
    ['last', [COPY_1, COPY_2, RAIN], ['Viento', 'Lluvias']]
  ] as Array<[string, Doc[], string[]]>) {
    it(`the different one ${label}: two warnings, and both old messages are retired`, async () => {
      route(...docs, { ...RAIN, ...OLD_1, event: 'Nevadas' }, { ...RAIN, ...OLD_2, event: 'Tormentas' });
      const { warnings } = await service().getWarnings('ar');
      expect(warnings.map(w => w.event)).toEqual(events);

      const text = await alertsText(IN_ALL, 'standard');
      expect(text).toContain('⚠️ **2 active warnings matched to your location**');
      expect(text.split('**Viento**')).toHaveLength(2);
    });
  }

  it('a Cancel of the shared triple ends neither', async () => {
    route(COPY_1, RAIN, COPY_2, CANCEL);
    const { warnings } = await service().getWarnings('ar');
    expect(warnings.map(w => w.event)).toEqual(['Viento', 'Lluvias']);
  });

  it('the second copy takes no display slot: the tenth warning is still named', async () => {
    const others = Array.from({ length: 8 }, (_, i): Doc => ({ ...RAIN, id: `${ID}.otro.${i}`, event: `Aviso ${i}` }));
    route(COPY_1, COPY_2, RAIN, ...others);
    const text = await alertsText(IN_ALL, 'standard');
    expect(text).toContain('⚠️ **10 active warnings matched to your location**');
    expect(text).toContain('**Aviso 7**');
  });
});

it('the rule is the same for another feed: Saudi Arabia keeps three warnings with one triple apart', async () => {
  const docs = [RAIN, WIND_90, WIND_80];
  const links = docs.map((_, i) => `https://www.ncm.gov.sa/cap/en/alerts/${i}.xml`);
  const { indexUrl } = NATIONAL_CAP_FEEDS.sa;
  const items = links.map(link => `<item><title>Alert</title><link>${link}</link><guid>${link}</guid></item>`).join('');
  const bodies = new Map<string, string>(links.map((link, i) => [link, xml(docs[i])]));
  bodies.set(
    indexUrl,
    `<?xml version="1.0"?><rss version="2.0"><channel><title>NCM</title><link>${indexUrl}</link>` +
      `<description>Alerts</description>${items}</channel></rss>`
  );
  mockGet.mockImplementation((url: string) => {
    const data = bodies.get(url);
    return data === undefined ? Promise.reject(new Error('unexpected URL')) : Promise.resolve({ data, status: 200 });
  });
  const sa = new NationalCapService({ feeds: { sa: NATIONAL_CAP_FEEDS.sa }, now: () => NOW, backoffJitter: () => 0.5 });
  const { warnings } = await sa.getWarnings('sa');
  expect(warnings.map(w => [w.description, w.polygons.map(ring => ring[0])])).toEqual([
    [RAIN.description, [[-40, -70]]],
    [WIND_90.description, [[-42, -72]]],
    [WIND_80.description, [[-41, -71]]]
  ]);
});

describe('one text, one copy with a ring and one with only an area text', () => {
  const MAPPED: Doc = { ...WIND_90, msgType: 'Update', references: reference(OLD_1) };
  const AREA_ONLY: Doc = { ...MAPPED, references: reference(OLD_2), areaDesc: 'Toda la provincia', rings: [] };

  for (const [label, docs] of [
    ['mapped copy first', [MAPPED, AREA_ONLY]],
    ['area-only copy first', [AREA_ONLY, MAPPED]]
  ] as Array<[string, Doc[]]>) {
    it(`${label}: outside the ring the country-level warning still shows`, async () => {
      route(...docs);
      const text = await alertsText(OUTSIDE, 'standard');
      expect(text).toContain('**Country-level warnings**');
      expect(text.split('**Viento**')).toHaveLength(2);
      expect(text).toContain(AREA_ONLY.areaDesc);
      expect(text).not.toContain('✅');
      expect(text).not.toContain('could not be loaded or parsed');

      const summary = await summaryText(OUTSIDE);
      expect(summary).toContain('**Country-level (no usable geometry):** Moderate: 1\n');
      expect(summary).not.toContain('✅');
      expect(summary).not.toContain('could not be loaded or parsed');
    });
  }
});

describe('a Cancel that names the shared triple', () => {
  const CANCEL: Doc = {
    ...RAIN,
    id: `${ID}.cancel`,
    sent: '2026-12-20T02:00:00-03:00',
    msgType: 'Cancel',
    references: reference(RAIN),
    event: 'Cancelado'
  };

  it('two different warnings: both stay, and there is no all-clear', async () => {
    route(RAIN, WIND_90, CANCEL);
    const text = await alertsText(IN_ALL, 'full');
    expect(text).toContain('⚠️ **2 active warnings matched to your location**');
    expect(text).toContain(RAIN.description);
    expect(text).toContain(WIND_90.description);
    expect(text).not.toContain('✅');
  });

  it('two equal copies: both go, and the answer is the all-clear', async () => {
    const all = [WIND_90, { ...WIND_90, references: reference(OLD_1) }];
    route(...all);
    expect(await alertsText(IN_ALL, 'full')).toContain('⚠️ **1 active warning matched to your location**');
    route(...all, CANCEL);
    const text = await alertsText(IN_ALL, 'full');
    expect(text).toContain('✅ **No active weather alerts');
    expect(text).not.toContain(WIND_90.description);
  });

  describe('linked polygons', () => {
    const LINKED_AR: NationalCapFeed = { ...NATIONAL_CAP_FEEDS.ar, polygonSource: 'linked-parameter' };
    const URL_RAIN = 'https://ssl.smn.gob.ar/feeds/CAP/poligonos/lluvia.xml';
    const URL_WIND = 'https://ssl.smn.gob.ar/feeds/CAP/poligonos/viento.xml';
    const polygonBody = (ring: string): string =>
      `<?xml version="1.0"?><alert><identifier>${ID}</identifier><polygon>${ring}</polygon></alert>`;
    const extra = { [URL_RAIN]: polygonBody(RING_RAIN), [URL_WIND]: polygonBody(RING_WIND_90) };
    const polygonGets = (): unknown[] =>
      mockGet.mock.calls.map(call => call[0] as unknown).filter(url => url === URL_RAIN || url === URL_WIND);

    it('two different warnings: each one that stays gets its own polygon', async () => {
      routeWith(
        extra,
        { ...RAIN, rings: [], polygonUrl: URL_RAIN },
        { ...WIND_90, rings: [], polygonUrl: URL_WIND },
        CANCEL
      );
      const { warnings } = await service(LINKED_AR).getWarnings('ar');
      expect(warnings.map(w => [w.event, w.polygons.map(ring => ring[0]), w.polygonUnavailable])).toEqual([
        ['Lluvias', [[-40, -70]], undefined],
        ['Viento', [[-42, -72]], undefined]
      ]);
      expect(polygonGets()).toEqual([URL_RAIN, URL_WIND]);
    });

    it('control: two equal copies are cancelled, so no polygon is fetched', async () => {
      const copy: Doc = { ...RAIN, rings: [], polygonUrl: URL_RAIN };
      routeWith(extra, copy, copy, CANCEL);
      expect((await service(LINKED_AR).getWarnings('ar')).warnings).toEqual([]);
      expect(polygonGets()).toEqual([]);
    });
  });
});
