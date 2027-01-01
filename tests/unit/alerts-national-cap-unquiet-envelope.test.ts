/**
 * Row 301 through `handleGetAlerts` and `handleGetWeatherSummary`: an empty active view under an
 * index envelope that failed its feed's quiet check is an error, never a green check.
 *
 * Drives the REAL `NationalCapService` over the shipped feed map (G225, G48), axios mocked at the
 * service client's `get` (G70): `th` (TMD) and `ar` (SMN Argentina), strict RSS feeds that keep
 * expired items, and `mx` (SMN-CONAGUA), windowed Atom. The Google fake HAS a key, so a fall-through
 * to Google would show (G225). The summary runs with `include: ['alerts']` (G19).
 *
 * The clock is injected and frozen at 2026-12-11T12:00:00Z (G67). Expired documents end at
 * 2026-12-11T11:00:00Z, active ones at 2026-12-12T00:00:00Z. `mx`'s windowed Atom rule accepts any
 * one of the feed `id`, `updated` or `title`, so its bad envelope carries none of the three; the
 * entry `updated` stays inside the 7-day window and the CAP document expires on its own.
 *
 * Assertions read whole rendered lines (G62). See national-cap-unquiet-envelope.test.ts for the
 * service-level rows.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi, type MockInstance } from 'vitest';

// CacheConfig reads this at import (G21).
const { mockGet, savedCacheEnabled } = vi.hoisted(() => {
  const saved = process.env.CACHE_ENABLED;
  process.env.CACHE_ENABLED = 'true';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'alerts-national-cap-unquiet-envelope-test';
  return { mockGet: vi.fn(), savedCacheEnabled: saved };
});

afterAll(() => {
  if (savedCacheEnabled === undefined) delete process.env.CACHE_ENABLED;
  else process.env.CACHE_ENABLED = savedCacheEnabled;
});

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args),
      interceptors: { response: { use: () => undefined } }
    }))
  }
}));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import { usePlainFeeds } from '../helpers/plainNationalFeed.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const START_MS = Date.parse('2026-12-11T12:00:00Z');
const EXPIRED = '2026-12-11T11:00:00+00:00';
const ACTIVE = '2026-12-12T00:00:00+00:00';

type Country = 'th' | 'ar' | 'mx';

const POINT: Record<Country, { latitude: number; longitude: number }> = {
  th: { latitude: 13.7563, longitude: 100.5018 },
  ar: { latitude: -34.6, longitude: -58.4 },
  mx: { latitude: 19.43, longitude: -99.13 }
};

/** A closed `lat,lon` ring around each test point. */
const RING: Record<Country, string> = {
  th: '13.5,100.3 13.5,100.7 13.9,100.7 13.9,100.3 13.5,100.3',
  ar: '-34.9,-58.7 -34.9,-58.1 -34.3,-58.1 -34.3,-58.7 -34.9,-58.7',
  mx: '19.2,-99.4 19.2,-98.9 19.7,-98.9 19.7,-99.4 19.2,-99.4'
};

const DOC_BASE: Record<Country, string> = {
  th: 'https://www.tmd.go.th/uploads/CAP/en/',
  ar: 'https://ssl.smn.gob.ar/CAP/',
  mx: 'https://smn.conagua.gob.mx/tools/PHP/feedsmn/'
};
const LANGUAGE: Record<Country, string> = { th: 'en-US', ar: 'es-AR', mx: 'es-MX' };
const COUNTRY_NAME: Record<Country, string> = { th: 'Thailand', ar: 'Argentina', mx: 'Mexico' };

const docUrl = (country: Country, id: string): string => `${DOC_BASE[country]}${id}.xml`;

function capDoc(country: Country, id: string, expires: string): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
    `<identifier>${id}</identifier><sender>${country}@example.org</sender>` +
    '<sent>2026-12-11T06:00:00+00:00</sent><status>Actual</status><msgType>Alert</msgType>' +
    `<scope>Public</scope><info><language>${LANGUAGE[country]}</language><category>Met</category>` +
    '<event>Heavy Rain</event><urgency>Expected</urgency><severity>Moderate</severity>' +
    '<certainty>Likely</certainty><effective>2026-12-11T06:00:00+00:00</effective>' +
    `<expires>${expires}</expires>` +
    '<headline>Warning</headline><description>Text</description>' +
    `<area><areaDesc>Zone</areaDesc><polygon>${RING[country]}</polygon></area>` +
    '</info></alert>'
  );
}

function member(country: Country, id: string): string {
  const url = docUrl(country, id);
  if (country === 'mx') {
    return (
      `<entry><id>${id}</id><updated>2026-12-11T06:00:00+00:00</updated>` +
      `<link type="application/cap+xml" href="${url}"/></entry>`
    );
  }
  return `<item><guid>${id}</guid><pubDate>Fri, 11 Dec 2026 06:00:00 +0000</pubDate><link>${url}</link></item>`;
}

const ENVELOPES = {
  th: {
    quiet: '<title>TMD CAP Alerts</title><link>https://www.tmd.go.th/</link>',
    noTitle: '<link>https://www.tmd.go.th/</link><description>Alerts</description>',
    noLink: '<title>TMD CAP Alerts</title><description>Alerts</description>'
  },
  ar: {
    quiet: '<title>SMN CAP</title><link>https://ssl.smn.gob.ar/</link>',
    noTitle: '<link>https://ssl.smn.gob.ar/</link><description>Alertas</description>',
    noLink: '<title>SMN CAP</title><description>Alertas</description>'
  },
  mx: {
    noMetadata: '<author><name>SMN</name></author>'
  }
} as const;

function indexBody(country: Country, meta: string, members: string[]): string {
  if (country === 'mx') {
    return `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${meta}${members.join('')}</feed>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>${meta}${members.join('')}</channel></rss>`;
}

function serve(country: Country, index: string, docs: Record<string, string>): void {
  mockGet.mockImplementation((url: string) => {
    if (url === NATIONAL_CAP_FEEDS[country].indexUrl) {
      return Promise.resolve({ data: index, status: 200 });
    }
    const body = docs[url];
    if (body !== undefined) {
      return Promise.resolve({ data: body, status: 200 });
    }
    return Promise.reject(new Error(`unexpected URL in test: ${url}`));
  });
}

const shapeSentence = (country: Country): string =>
  `${NATIONAL_CAP_FEEDS[country].publisher} alert feed index has an unexpected shape`;

// ---------------------------------------------------------------------------
// Handler plumbing
// ---------------------------------------------------------------------------

const emptyStore = { get: vi.fn(() => undefined), getAll: vi.fn(() => ({})) } as unknown as LocationStore;
const emptyGeocoding = { search: vi.fn(async () => []) } as unknown as GeocodingService;
const meteoAlarm = { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService;
const geoMet = { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService;

function makeNoaaFake(): NOAAService {
  return {
    getStations: vi.fn(async () => ({ features: [] })),
    getAlerts: vi.fn(async () => ({ updated: '2026-12-11T00:00:00Z', features: [] }))
  } as unknown as NOAAService;
}

/** A Google fake that HAS a key, so a fall-through would show (G225). */
function makeGoogleFake(): GoogleWeatherService {
  return {
    isKeyAvailable: vi.fn(() => true),
    getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true }))
  } as unknown as GoogleWeatherService;
}

let clock = START_MS;
let warnSpy: MockInstance<typeof logger.warn>;
let google: GoogleWeatherService;

function newService(): NationalCapService {
  return new NationalCapService({ now: () => new Date(clock) });
}

async function alertsText(country: Country): Promise<string> {
  const out = await handleGetAlerts(
    { ...POINT[country] },
    makeNoaaFake(),
    emptyStore,
    emptyGeocoding,
    meteoAlarm,
    geoMet,
    nominatimAnswering(country),
    google,
    newService()
  );
  return out.content[0].text;
}

async function summaryText(country: Country): Promise<string> {
  const out = await handleGetWeatherSummary(
    { ...POINT[country], include: ['alerts'] },
    makeNoaaFake(),
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    emptyStore,
    emptyGeocoding,
    meteoAlarm,
    geoMet,
    nominatimAnswering(country),
    google,
    newService()
  );
  return out.content[0].text;
}

async function rejection(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected a rejection');
}

// The rules below hold on any feed; what the shipped entry says itself is in `national-cap-thailand-feed.test.ts`.
usePlainFeeds('th');

beforeEach(() => {
  clock = START_MS;
  mockGet.mockReset();
  warnSpy = vi.spyOn(logger, 'warn');
  google = makeGoogleFake();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const BAD_ENVELOPES: Array<{ name: string; country: Country; meta: string }> = [
  { name: 'th: no channel title', country: 'th', meta: ENVELOPES.th.noTitle },
  { name: 'th: no channel link', country: 'th', meta: ENVELOPES.th.noLink },
  { name: 'ar: no channel title', country: 'ar', meta: ENVELOPES.ar.noTitle },
  { name: 'ar: no channel link', country: 'ar', meta: ENVELOPES.ar.noLink },
  { name: 'mx: no feed id, updated or title', country: 'mx', meta: ENVELOPES.mx.noMetadata }
];

describe('row 301 through get_alerts and the summary', () => {
  for (const { name, country, meta } of BAD_ENVELOPES) {
    describe(name, () => {
      it('one expired item: get_alerts rejects with the publisher sentence, never Google', async () => {
        serve(country, indexBody(country, meta, [member(country, 'x-1')]), {
          [docUrl(country, 'x-1')]: capDoc(country, 'x-1', EXPIRED)
        });

        expect(await rejection(alertsText(country))).toBe(shapeSentence(country));
        expect(warnSpy).toHaveBeenCalledWith('National CAP index unusable', {
          country,
          reason: 'empty-view-unquiet-envelope',
          securityEvent: true
        });
        expect(google.getPublicAlerts).not.toHaveBeenCalled();
      });

      it('one expired item: the summary shows its alerts section as unavailable, no check mark', async () => {
        serve(country, indexBody(country, meta, [member(country, 'x-1')]), {
          [docUrl(country, 'x-1')]: capDoc(country, 'x-1', EXPIRED)
        });

        const text = await summaryText(country);

        expect(text).toContain('## alerts (unavailable)\n');
        expect(text).toContain(`⚠️ Could not retrieve alerts data for this location: ${shapeSentence(country)}\n`);
        expect(text).not.toContain('✅');
        expect(text).not.toContain(`No active weather alerts for your location in ${COUNTRY_NAME[country]}.`);
        expect(google.getPublicAlerts).not.toHaveBeenCalled();
      });

      it('one active item covering the point: the warning renders, no error', async () => {
        serve(country, indexBody(country, meta, [member(country, 'x-1')]), {
          [docUrl(country, 'x-1')]: capDoc(country, 'x-1', ACTIVE)
        });

        const text = await alertsText(country);

        expect(text).toContain(`# Weather Alerts — ${COUNTRY_NAME[country]}\n`);
        expect(text).toContain('⚠️ **1 active warning matched to your location**\n');
        expect(text).not.toContain('✅');
        expect(google.getPublicAlerts).not.toHaveBeenCalled();
      });

      it('one active item covering the point: the summary renders the warning, not the unavailable section', async () => {
        serve(country, indexBody(country, meta, [member(country, 'x-1')]), {
          [docUrl(country, 'x-1')]: capDoc(country, 'x-1', ACTIVE)
        });

        const text = await summaryText(country);

        expect(text).toContain('⚠️ **1 active warning matched to your location**\n');
        expect(text).not.toContain('(unavailable)');
      });

      it('one expired item and one unreadable document: the not-all-clear text, no check mark', async () => {
        serve(country, indexBody(country, meta, [member(country, 'x-1'), member(country, 'x-2')]), {
          [docUrl(country, 'x-1')]: capDoc(country, 'x-1', EXPIRED),
          [docUrl(country, 'x-2')]: '<html><body>maintenance</body></html>'
        });

        const text = await alertsText(country);

        expect(text).toContain('ℹ️ **No alert in force among those that could be read.**\n');
        expect(text).toContain(`⚠️ *1 alert in the ${NATIONAL_CAP_FEEDS[country].publisher} feed could not be loaded and is not shown`);
        expect(text).not.toContain('✅');
      });
    });
  }
});

describe('control: a quiet envelope', () => {
  it('th: only expired items renders the honest empty answer', async () => {
    serve('th', indexBody('th', ENVELOPES.th.quiet, [member('th', 'x-1')]), {
      [docUrl('th', 'x-1')]: capDoc('th', 'x-1', EXPIRED)
    });

    const text = await alertsText('th');

    expect(text).toContain('✅ **No active weather alerts for your location in Thailand.**\n');
    expect(text).toContain("*Checked against TMD's public CAP feed — no active warnings nationwide.*\n");
    expect(google.getPublicAlerts).not.toHaveBeenCalled();
  });

  it('th: the summary carries the same honest empty answer', async () => {
    serve('th', indexBody('th', ENVELOPES.th.quiet, [member('th', 'x-1')]), {
      [docUrl('th', 'x-1')]: capDoc('th', 'x-1', EXPIRED)
    });

    const text = await summaryText('th');

    expect(text).toContain('✅ **No active weather alerts for your location in Thailand.**\n');
    expect(text).not.toContain('(unavailable)');
  });
});
