/**
 * A national CAP index that repeats one identifier under a new link is not an all-clear: the repeat's
 * document is never read, so it counts as an alert that could not be loaded (G8). Driven through the real
 * NationalCapService behind the axios seam (G70), shipped feed `ar` with reverseCountry stubbed (G225),
 * clock anchored (G67), through get_alerts and get_weather_summary (G19).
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
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';

const NOW = new Date('2026-12-04T07:50:28Z');

const INDEX_URL = 'https://ssl.smn.gob.ar/CAP/AR.php';
const SSL = 'https://ssl.smn.gob.ar/feeds/CAP/xml_generados/';
const URL_EXPIRED = `${SSL}CAP_20261203090619_Tormenta_Patagonia_alertas_alertas_2.xml`;
const URL_LIVE = `${SSL}CAP_20261203090727_Tormenta_Llanura_alertas_alertas_2.xml`;
const GUID = 'urn:oid:2.49.0.1.32.0.2026.12.03.09.06.12.2';

/** Lapsed at NOW. */
const EXPIRED = '2026-12-04T03:00:00-03:00';
/** Live at NOW. */
const EXPIRES = '2026-12-05T20:59:59-03:00';
const RING = '-38.0,-66.0 -38.0,-64.5 -39.5,-64.5 -39.5,-66.0 -38.0,-66.0';
/** Inside RING. */
const POINT = { latitude: -38.85, longitude: -65.35 };

function doc(expires: string, description: string): string {
  return (
    `<?xml version="1.0"?>\n<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${GUID}</identifier>` +
    `<sender>smn@smn.gob.ar</sender><sent>2026-12-03T09:06:12-03:00</sent><status>Actual</status>` +
    `<msgType>Alert</msgType><scope>Public</scope>` +
    `<info><language>es-AR</language><category>Met</category><event>Tormentas</event>` +
    `<urgency>Future</urgency><severity>Moderate</severity><certainty>Likely</certainty>` +
    `<expires>${expires}</expires>` +
    `<senderName>Servicio Meteorologico Nacional (SMN) de Argentina</senderName><headline>Tormentas</headline>` +
    `<description>${description}</description><instruction>Evita salir.</instruction>` +
    `<area><areaDesc></areaDesc><polygon>${RING}</polygon></area></info></alert>`
  );
}

/** An index item carrying the one shared GUID and its own link. */
function item(link: string): string {
  return (
    `<item><title>Tormenta</title><link>${link}</link><description>Tormenta.</description>` +
    `<guid>${GUID}</guid><pubDate>Fri, 04 Dec 2026 07:00:02 GMT</pubDate></item>`
  );
}

const CHANNEL_HEAD =
  `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel>` +
  `<title>Ultimos Avisos publicados por el Servicio Meteorologico Nacional (SMN) de Argentina</title>` +
  `<link>https://ssl.smn.gob.ar/CAP/AR.php</link>` +
  `<description>Ultimos Avisos publicados por el Servicio Meteorologico Nacional (SMN) de Argentina</description>` +
  `<language>es</language><pubDate>Fri, 04 Dec 2026 07:50:28 GMT</pubDate>`;

/** Serve an index of `links` (one shared GUID) and the two documents. */
function route(links: string[]): void {
  const indexBody = `${CHANNEL_HEAD}${links.map(item).join('')}</channel></rss>`;
  const bodies: Record<string, string> = {
    [URL_EXPIRED]: doc(EXPIRED, 'copia vencida'),
    [URL_LIVE]: doc(EXPIRES, 'copia vigente')
  };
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

/** Every URL requested so far (the call is `get(url, config)`, so compare the first argument). */
function requested(): unknown[] {
  return mockGet.mock.calls.map(call => call[0]);
}

function service(): NationalCapService {
  return new NationalCapService({
    feeds: { ar: NATIONAL_CAP_FEEDS.ar },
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

async function alertsText(): Promise<string> {
  const s = stubs();
  const out = await handleGetAlerts(
    POINT, s.noaa, s.store, s.geocoding, s.meteoAlarm, s.geoMet, s.nominatim, s.google, service()
  );
  return out.content[0].text;
}

/** `get_weather_summary` with `include: ['alerts']` (G19). */
async function summaryText(): Promise<string> {
  const s = stubs();
  const out = await handleGetWeatherSummary(
    { ...POINT, include: ['alerts'] },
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

const UNAVAILABLE =
  '1 alert in the SMN Argentina feed could not be loaded and is not shown — this is not an all-clear for those alerts.';

describe('national CAP index repeating one GUID under a new link', () => {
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

  it('get_alerts states the unread repeat and shows no all-clear', async () => {
    route([URL_EXPIRED, URL_LIVE]);
    const text = await alertsText();
    expect(text).toContain(UNAVAILABLE);
    expect(text).not.toContain('✅');
    expect(requested()).toContain(URL_EXPIRED);
    expect(requested()).not.toContain(URL_LIVE);
  });

  it('get_weather_summary alerts section states the unread repeat and shows no all-clear', async () => {
    route([URL_EXPIRED, URL_LIVE]);
    const text = await summaryText();
    expect(text).toContain(UNAVAILABLE);
    expect(text).not.toContain('✅');
    expect(requested()).not.toContain(URL_LIVE);
  });

  it('control: without the repeat the expired alert reads as the feed no-warnings answer', async () => {
    route([URL_EXPIRED]);
    const text = await alertsText();
    expect(text).toContain('✅');
    expect(text).not.toContain('could not be loaded');
    expect(requested()).not.toContain(URL_LIVE);
  });

  it('control through get_weather_summary: no repeat, no unavailable line', async () => {
    route([URL_EXPIRED]);
    const text = await summaryText();
    expect(text).toContain('✅');
    expect(text).not.toContain('could not be loaded');
  });
});
