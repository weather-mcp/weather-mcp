/**
 * National CAP: documents loaded, none of them is in force, and another alert could not be loaded.
 * The answer says that nothing read is in force. It does not say that the whole list failed, and it
 * shows no all-clear.
 *
 * Part A drives the real NationalCapService behind the axios seam (G70), shipped feed `ar` with
 * reverseCountry stubbed (G225), clock anchored (G67), through get_alerts and get_weather_summary
 * (G19), each at its own default detail. Part B gives the handler a hand-built service result and
 * compares the whole rendered string. The literals of rows 7 to 12 were captured from `main` @
 * 14d70522 for exactly these fixtures.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';

// CacheConfig reads this at import (G21). Row 3 reads the cached list, so the cache must be on.
const { mockGet, savedCacheEnabled } = vi.hoisted(() => {
  const saved = process.env.CACHE_ENABLED;
  process.env.CACHE_ENABLED = 'true';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'national-cap-none-in-force-test';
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
import type { NationalCapResult, NationalCapWarning } from '../../src/types/cap.js';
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

const NEW_HEADLINE = 'ℹ️ **No alert in force among those that could be read.**';

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

/** Every collaborator except national CAP. `country` is what the country lookup answers. */
function stubs(country: string): {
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
    nominatim: { reverseCountry: vi.fn(async () => country) } as unknown as NominatimService,
    google: { isKeyAvailable: vi.fn(() => false) } as unknown as GoogleWeatherService
  };
}

// ---------------------------------------------------------------------------
// Part A: the real service, both tools
// ---------------------------------------------------------------------------

const INDEX_URL = 'https://ssl.smn.gob.ar/CAP/AR.php';
const SSL = 'https://ssl.smn.gob.ar/feeds/CAP/xml_generados/';
const URL_ONE = `${SSL}CAP_20261203090612_Tormenta_Patagonia_alertas_alertas_1.xml`;
const URL_TWO = `${SSL}CAP_20261203090619_Tormenta_Patagonia_alertas_alertas_2.xml`;
const URL_MISSING = `${SSL}CAP_20261203090727_Tormenta_Llanura_alertas_alertas_3.xml`;
const ID_ONE = 'urn:oid:2.49.0.1.32.0.2026.12.03.09.06.12.1';
const ID_TWO = 'urn:oid:2.49.0.1.32.0.2026.12.03.09.06.12.2';
const SENDER = 'smn@smn.gob.ar';
const SENT = '2026-12-03T09:06:12-03:00';

/** Lapsed at NOW. */
const LAPSED = '2026-12-04T03:00:00-03:00';
/** Live at NOW. */
const LIVE = '2026-12-05T20:59:59-03:00';
/** Two minutes after NOW, so it lapses inside the 5-minute list TTL. */
const LAPSES_SOON = '2026-12-04T04:52:28-03:00';
const RING = '-38.0,-66.0 -38.0,-64.5 -39.5,-64.5 -39.5,-66.0 -38.0,-66.0';
/** Inside RING. */
const POINT = { latitude: -38.85, longitude: -65.35 };

/** One CAP document. `cancels` makes it a Cancel that names that message by its full identity. */
function doc(identifier: string, expires: string, cancels?: string): string {
  const kind =
    cancels === undefined
      ? `<msgType>Alert</msgType><scope>Public</scope>`
      : `<msgType>Cancel</msgType><scope>Public</scope><references>${SENDER},${cancels},${SENT}</references>`;
  return (
    `<?xml version="1.0"?>\n<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${identifier}</identifier>` +
    `<sender>${SENDER}</sender><sent>${SENT}</sent><status>Actual</status>${kind}` +
    `<info><language>es-AR</language><category>Met</category><event>Tormentas</event>` +
    `<urgency>Future</urgency><severity>Moderate</severity><certainty>Likely</certainty>` +
    `<expires>${expires}</expires>` +
    `<senderName>Servicio Meteorologico Nacional (SMN) de Argentina</senderName><headline>Tormentas</headline>` +
    `<description>Tormentas fuertes.</description><instruction>Evita salir.</instruction>` +
    `<area><areaDesc></areaDesc><polygon>${RING}</polygon></area></info></alert>`
  );
}

/** An index item with a GUID of its own, taken from its link. */
function item(link: string): string {
  return (
    `<item><title>Tormenta</title><link>${link}</link><description>Tormenta.</description>` +
    `<guid>${link.slice(SSL.length)}</guid><pubDate>Fri, 04 Dec 2026 07:00:02 GMT</pubDate></item>`
  );
}

const CHANNEL_HEAD =
  `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel>` +
  `<title>Ultimos Avisos publicados por el Servicio Meteorologico Nacional (SMN) de Argentina</title>` +
  `<link>https://ssl.smn.gob.ar/CAP/AR.php</link>` +
  `<description>Ultimos Avisos publicados por el Servicio Meteorologico Nacional (SMN) de Argentina</description>` +
  `<language>es</language><pubDate>Fri, 04 Dec 2026 07:50:28 GMT</pubDate>`;

/** What the index lists and each document serves; a URL with no entry answers 404. */
let links: string[] = [];
let docs: Record<string, string> = {};

function setRoutes(): void {
  mockGet.mockImplementation((url: string) => {
    if (url === INDEX_URL) {
      const data = `${CHANNEL_HEAD}${links.map(item).join('')}</channel></rss>`;
      return Promise.resolve({ data, status: 200 });
    }
    const body = docs[url];
    return body === undefined
      ? Promise.reject({ response: { status: 404 } })
      : Promise.resolve({ data: body, status: 200 });
  });
}

/** How many times the index has been requested so far. */
function indexRequests(): number {
  return mockGet.mock.calls.filter(call => call[0] === INDEX_URL).length;
}

/** The service's clock follows the faked one, so a list can be read later than it was cached. */
function service(): NationalCapService {
  return new NationalCapService({
    feeds: { ar: NATIONAL_CAP_FEEDS.ar },
    now: () => new Date(),
    backoffJitter: () => 0.5
  });
}

type Caller = (cap: NationalCapService) => Promise<string>;

const alertsText: Caller = async cap => {
  const s = stubs('ar');
  const out = await handleGetAlerts(
    { ...POINT }, s.noaa, s.store, s.geocoding, s.meteoAlarm, s.geoMet, s.nominatim, s.google, cap
  );
  return out.content[0].text;
};

/** `get_weather_summary` with `include: ['alerts']` (G19). */
const summaryText: Caller = async cap => {
  const s = stubs('ar');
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
    cap
  );
  return out.content[0].text;
};

const ONE_UNAVAILABLE = '1 alert in the SMN Argentina feed could not be loaded and is not shown';
const CLOSING =
  "*Checked against SMN Argentina's public CAP feed. The 1 alert above could not be read, so this is not a full all-clear.*";
const LIST_FAILED = 'ℹ️ **The SMN Argentina alert list could not be loaded for your location.**';

/** The whole answer of rows 1, 2 and 3: one unreadable alert, and nothing that was read is in force. */
function expectNoneInForce(text: string): void {
  expect(text).toContain(`${NEW_HEADLINE}\n\n${CLOSING}\n\n`);
  expect(count(text, ONE_UNAVAILABLE)).toBe(1);
  expect(text).not.toContain('✅');
  expect(text).not.toContain('alert list could not be loaded for your location');
}

describe.each([
  ['get_alerts', alertsText],
  ['get_weather_summary alerts section', summaryText]
] as Array<[string, Caller]>)('national CAP none in force through %s', (_name, call) => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    mockGet.mockReset();
    links = [];
    docs = {};
    setRoutes();
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('row 1: one expired document and one 404', async () => {
    links = [URL_ONE, URL_MISSING];
    docs = { [URL_ONE]: doc(ID_ONE, LAPSED) };
    expectNoneInForce(await call(service()));
  });

  it('row 2: a live warning, the Cancel that names it, and one 404', async () => {
    // Nothing here has expired, so the headline must not say "expired".
    links = [URL_ONE, URL_TWO, URL_MISSING];
    docs = { [URL_ONE]: doc(ID_ONE, LIVE), [URL_TWO]: doc(ID_TWO, LIVE, ID_ONE) };
    expectNoneInForce(await call(service()));
  });

  it('row 3: the warning expires while the list is cached', async () => {
    links = [URL_ONE, URL_MISSING];
    docs = { [URL_ONE]: doc(ID_ONE, LAPSES_SOON) };
    const cap = service();
    const first = await call(cap);
    expect(first).toContain('⚠️ **1 active warning matched to your location**');
    expect(first).not.toContain(NEW_HEADLINE);

    vi.setSystemTime(new Date(NOW.getTime() + 3 * 60 * 1000));
    const second = await call(cap);
    expect(indexRequests()).toBe(1);
    expectNoneInForce(second);
  });

  it('row 4: every document answers 404, so the list did fail', async () => {
    links = [URL_ONE, URL_MISSING];
    const text = await call(service());
    expect(text).toContain('2 alerts in the SMN Argentina feed could not be loaded and are not shown');
    expect(text).toContain(LIST_FAILED);
    expect(text).not.toContain(NEW_HEADLINE);
    expect(text).not.toContain('✅');
  });
});

// ---------------------------------------------------------------------------
// Part B: hand-built results, whole-string comparison
// ---------------------------------------------------------------------------

const NEW_DELHI = { latitude: 28.61, longitude: 77.21 };
const MEXICO_CITY = { latitude: 19.4326, longitude: -99.1332 };

const RING_AROUND_DELHI: Array<[number, number]> = [[28, 77], [28, 78], [29, 78], [29, 77], [28, 77]];
const RING_ELSEWHERE: Array<[number, number]> = [[10, 70], [10, 71], [11, 71], [11, 70], [10, 70]];

function warning(identifier: string, ring: Array<[number, number]>): NationalCapWarning {
  return {
    identifier,
    status: 'Actual',
    msgType: 'Alert',
    references: [],
    event: 'Heavy Rainfall Warning',
    severity: 'Severe',
    urgency: 'Expected',
    certainty: 'Likely',
    sent: '2026-12-04T06:00:00+05:30',
    expires: '2026-12-04T18:00:00+05:30',
    headline: 'Heavy rainfall expected',
    description: 'Widespread heavy rain.',
    instruction: 'Avoid low-lying areas.',
    senderName: 'IMD',
    areaDesc: ['Somewhere'],
    polygons: [ring],
    countryCode: 'in'
  };
}

type Outcomes = NonNullable<NationalCapResult['documentOutcomes']>;

function outcomes(loaded: number, unreachable: number): Outcomes {
  return { loaded, unusable: 0, refused: 0, unreachable, unsettled: 0 };
}

/**
 * A hand-built service result. No parameter has a default (G95): a default would turn the absent
 * `documentOutcomes` of row 8 into a present one.
 */
function result(
  warnings: NationalCapWarning[],
  unavailableCount: number,
  indexTrimmed: boolean,
  documentOutcomes: Outcomes | 'absent'
): NationalCapResult {
  const base = { warnings, unavailableCount, polygonUnavailableCount: 0, indexTrimmed };
  return documentOutcomes === 'absent' ? base : { ...base, documentOutcomes };
}

async function render(country: 'in' | 'mx', built: NationalCapResult): Promise<string> {
  const s = stubs(country);
  const cap = { getWarnings: vi.fn(async () => built) } as unknown as NationalCapService;
  const point = country === 'in' ? NEW_DELHI : MEXICO_CITY;
  const out = await handleGetAlerts(
    { ...point }, s.noaa, s.store, s.geocoding, s.meteoAlarm, s.geoMet, s.nominatim, s.google, cap
  );
  return out.content[0].text;
}

const IN_HEAD = '# Weather Alerts — India\n\n**Location:** 28.6100, 77.2100\n\n';
const IN_TRIMMED =
  '*Note: the NDMA SACHET feed listed more than 200 alerts; only the first 200 were checked.*\n\n';
const IN_UNAVAILABLE =
  '⚠️ *2 alerts in the NDMA SACHET feed could not be loaded and are not shown — this is not an all-clear for those alerts.*\n\n';
const IN_LIST_FAILED = 'ℹ️ **The NDMA SACHET alert list could not be loaded for your location.**\n\n';
const IN_FOOT =
  '---\n*Data source: NDMA SACHET (National Disaster Management Authority, Government of India) — public domain; alerts shown unmodified as issued, times as published.*\n';

const MX_HEAD = '# Weather Alerts — Mexico\n\n**Location:** 19.4326, -99.1332\n\n';
const MX_TRIMMED =
  '*Note: the SMN-CONAGUA feed listed more than 200 alerts within the index window; only the first 200 entries within the index window were checked.*\n\n';
const MX_UNAVAILABLE =
  '⚠️ *2 alerts in the SMN-CONAGUA feed could not be loaded and are not shown — this is not an all-clear for those alerts.*\n\n';
const MX_FOOT =
  '---\n*Data source: SMN (Servicio Meteorológico Nacional, CONAGUA), via its public CAP feed (CC BY 4.0); alerts shown unmodified as issued, times as published.*\n';

describe('national CAP none in force: the closing sentence states every reason (G8)', () => {
  it('row 5: India, no index window', async () => {
    expect(await render('in', result([], 2, true, outcomes(1, 2)))).toBe(
      IN_HEAD + IN_TRIMMED + IN_UNAVAILABLE + `${NEW_HEADLINE}\n\n` +
        "*Checked against NDMA SACHET's public CAP feed. The 2 alerts above could not be read and alerts beyond the first 200 in the feed were not checked, so this is not a full all-clear.*\n\n" +
        IN_FOOT
    );
  });

  it('row 5b: India, untrimmed, two unreadable', async () => {
    expect(await render('in', result([], 2, false, outcomes(1, 2)))).toBe(
      IN_HEAD + IN_UNAVAILABLE + `${NEW_HEADLINE}\n\n` +
        "*Checked against NDMA SACHET's public CAP feed. The 2 alerts above could not be read, so this is not a full all-clear.*\n\n" +
        IN_FOOT
    );
  });

  it('row 6: Mexico, with an index window', async () => {
    expect(await render('mx', result([], 2, true, outcomes(1, 2)))).toBe(
      MX_HEAD + MX_TRIMMED + MX_UNAVAILABLE + `${NEW_HEADLINE}\n\n` +
        "*Checked against SMN-CONAGUA's public CAP feed. The 2 alerts above could not be read and alerts beyond the first 200 entries within the index window were not checked, so this is not a full all-clear.*\n\n" +
        MX_FOOT
    );
  });
});

describe('national CAP none in force: every other answer keeps its text', () => {
  it.each([
    ['row 7: nothing loaded, field present', outcomes(0, 2)],
    ['row 8: field absent', 'absent']
  ] as Array<[string, Outcomes | 'absent']>)('%s', async (_label, documentOutcomes) => {
    expect(await render('in', result([], 2, false, documentOutcomes))).toBe(
      IN_HEAD + IN_UNAVAILABLE + IN_LIST_FAILED + IN_FOOT
    );
    expect(await render('in', result([], 2, true, documentOutcomes))).toBe(
      IN_HEAD + IN_TRIMMED + IN_UNAVAILABLE + IN_LIST_FAILED + IN_FOOT
    );
  });

  it.each([
    ['untrimmed', false, '', 'The 2 alerts above could not be read, so this is not a full all-clear.'],
    [
      'trimmed',
      true,
      IN_TRIMMED,
      'The 2 alerts above could not be read and alerts beyond the first 200 in the feed were not checked, so this is not a full all-clear.'
    ]
  ] as Array<[string, boolean, string, string]>)(
    'row 9: one live warning elsewhere, %s',
    async (_label, indexTrimmed, note, closing) => {
      const built = result([warning('IN-E1', RING_ELSEWHERE)], 2, indexTrimmed, outcomes(1, 2));
      expect(await render('in', built)).toBe(
        IN_HEAD + note + IN_UNAVAILABLE +
          'ℹ️ **No alert covering your location among those that could be read.**\n\n' +
          `*Checked against NDMA SACHET's public CAP feed — 1 active warning elsewhere in India. ${closing}*\n\n` +
          IN_FOOT
      );
    }
  );

  it('row 10: one warning matched to the point', async () => {
    const built = result([warning('IN-M1', RING_AROUND_DELHI)], 2, false, outcomes(1, 2));
    expect(await render('in', built)).toBe(
      IN_HEAD + IN_UNAVAILABLE +
        '⚠️ **1 active warning matched to your location**\n\n🟠 **Heavy Rainfall Warning**\n\n---\n' +
        '**Headline:** Heavy rainfall expected\n**Severity:** Severe | **Urgency:** Expected | **Certainty:** Likely\n' +
        '**Area:** Somewhere\n**Issued:** 2026-12-04 06:00 (+05:30)\n**Expires:** 2026-12-04 18:00 (+05:30)\n\n' +
        '**Instructions:**\n```\nAvoid low-lying areas.\n```\n\n**Sender:** IMD\n\n' +
        '*Showing standard detail. Use detail="full" for complete warning descriptions.*\n\n' +
        IN_FOOT
    );
  });

  it('row 11: everything was read and nothing is in force', async () => {
    expect(await render('in', result([], 0, false, outcomes(1, 0)))).toBe(
      IN_HEAD +
        '✅ **No active weather alerts for your location in India.**\n\n' +
        "*Checked against NDMA SACHET's public CAP feed — no active warnings nationwide.*\n\n" +
        IN_FOOT
    );
  });

  it('row 12: the same over a trimmed index', async () => {
    expect(await render('in', result([], 0, true, outcomes(1, 0)))).toBe(
      IN_HEAD + IN_TRIMMED +
        'ℹ️ **No alert covering your location among those checked — this is not an all-clear.**\n\n' +
        "*Checked against NDMA SACHET's public CAP feed — no active warnings among the first 200 alerts; the rest of the feed was not checked.*\n\n" +
        IN_FOOT
    );
  });
});
