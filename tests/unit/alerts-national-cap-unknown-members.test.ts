/**
 * Row 344 through `handleGetAlerts` and `handleGetWeatherSummary`: a warning list whose item tag is
 * renamed is a list that could not be loaded, never a green check.
 *
 * Drives the REAL `NationalCapService` over the shipped feed map (G225, G48), axios mocked at the
 * service client's `get` (G70): `ar` (SMN Argentina, strict RSS) and `mx` (SMN-CONAGUA, windowed
 * Atom, not strict). The Google fake HAS a key, so a fall-through to Google would show (G225). The
 * summary runs with `include: ['alerts']` at its own default detail (G19). Every call builds a new
 * service (G166).
 *
 * The clock is injected at 2026-12-11T12:00:00Z (G67). Active documents end at 2026-12-12T00:00:00Z;
 * the `mx` entry and envelope `updated` (2026-12-11T06:00:00Z) sit inside its 7-day index window.
 *
 * Assertions read whole rendered lines (G62). See national-cap-unknown-members.test.ts for the
 * service rows.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'alerts-national-cap-unknown-members-test';
  return { mockGet: vi.fn() };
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
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const START_MS = Date.parse('2026-12-11T12:00:00Z');
const ACTIVE = '2026-12-12T00:00:00+00:00';

type Country = 'ar' | 'mx';

const POINT: Record<Country, { latitude: number; longitude: number }> = {
  ar: { latitude: -34.6, longitude: -58.4 },
  mx: { latitude: 19.43, longitude: -99.13 }
};

/** A closed `lat,lon` ring around each test point. */
const RING: Record<Country, string> = {
  ar: '-34.9,-58.7 -34.9,-58.1 -34.3,-58.1 -34.3,-58.7 -34.9,-58.7',
  mx: '19.2,-99.4 19.2,-98.9 19.7,-98.9 19.7,-99.4 19.2,-99.4'
};

const DOC_BASE: Record<Country, string> = {
  ar: 'https://ssl.smn.gob.ar/CAP/',
  mx: 'https://smn.conagua.gob.mx/tools/PHP/feedsmn/'
};
const LANGUAGE: Record<Country, string> = { ar: 'es-AR', mx: 'es-MX' };
const COUNTRY_NAME: Record<Country, string> = { ar: 'Argentina', mx: 'Mexico' };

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

/** One index member for `id`, under the element name `tag` (the feed's own name by default). */
function member(country: Country, id: string, tag?: string): string {
  const url = docUrl(country, id);
  if (country === 'mx') {
    const name = tag ?? 'entry';
    return (
      `<${name}><id>${id}</id><updated>2026-12-11T06:00:00+00:00</updated>` +
      `<link type="application/cap+xml" href="${url}"/></${name}>`
    );
  }
  const name = tag ?? 'item';
  return `<${name}><guid>${id}</guid><pubDate>Fri, 11 Dec 2026 06:00:00 +0000</pubDate><link>${url}</link></${name}>`;
}

/** The renamed member for each feed: RSS's `<item>` as `<entry>`, Atom's `<entry>` as `<item>`. */
const RENAMED: Record<Country, string> = { ar: 'entry', mx: 'item' };

const QUIET: Record<Country, string> = {
  ar: '<title>SMN CAP</title><link>https://ssl.smn.gob.ar/</link>',
  mx: '<updated>2026-12-11T06:00:00+00:00</updated>'
};

function indexBody(country: Country, members: string[]): string {
  if (country === 'mx') {
    return `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${QUIET.mx}${members.join('')}</feed>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>${QUIET.ar}${members.join('')}</channel></rss>`;
}

function serve(country: Country, index: string, docs: Record<string, string> = {}): void {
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

function indexRequests(country: Country): number {
  return mockGet.mock.calls.filter(call => call[0] === NATIONAL_CAP_FEEDS[country].indexUrl).length;
}

const notLoadedCaveat = (country: Country): string =>
  `⚠️ *1 alert in the ${NATIONAL_CAP_FEEDS[country].publisher} feed could not be loaded and is not shown — this is not an all-clear for those alerts.*\n`;
const notLoadedHeadline = (country: Country): string =>
  `ℹ️ **The ${NATIONAL_CAP_FEEDS[country].publisher} alert list could not be loaded for your location.**\n`;
const allClear = (country: Country): string =>
  `✅ **No active weather alerts for your location in ${COUNTRY_NAME[country]}.**\n`;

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

let google: GoogleWeatherService;

function newService(): NationalCapService {
  return new NationalCapService({ now: () => new Date(START_MS) });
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

function expectGoogleUntouched(): void {
  expect(google.getPublicAlerts).not.toHaveBeenCalled();
  expect(google.isKeyAvailable).not.toHaveBeenCalled();
}

beforeEach(() => {
  mockGet.mockReset();
  google = makeGoogleFake();
});

afterEach(() => {
  vi.restoreAllMocks();
});

for (const country of ['ar', 'mx'] as const) {
  describe(`${country}: get_alerts`, () => {
    it('a renamed member under a quiet envelope: no check mark, the list could not be loaded', async () => {
      serve(country, indexBody(country, [member(country, 'x-1', RENAMED[country])]));

      const text = await alertsText(country);

      expect(indexRequests(country)).toBe(1);
      expect(text).toContain(`# Weather Alerts — ${COUNTRY_NAME[country]}\n`);
      expect(text).toContain(notLoadedCaveat(country));
      expect(text).toContain(notLoadedHeadline(country));
      expect(text).not.toContain('✅');
      expectGoogleUntouched();
    });

    it('control: the member under its own name and in force renders the warning', async () => {
      serve(country, indexBody(country, [member(country, 'x-1')]), {
        [docUrl(country, 'x-1')]: capDoc(country, 'x-1', ACTIVE)
      });

      const text = await alertsText(country);

      expect(text).toContain('⚠️ **1 active warning matched to your location**\n');
      expect(text).not.toContain('could not be loaded');
      expect(text).not.toContain('✅');
      expectGoogleUntouched();
    });

    it('control: a quiet member-less envelope renders the all-clear', async () => {
      serve(country, indexBody(country, []));

      const text = await alertsText(country);

      expect(indexRequests(country)).toBe(1);
      expect(text).toContain(allClear(country));
      expect(text).not.toContain('could not be loaded');
      expectGoogleUntouched();
    });
  });
}

describe('ar: get_weather_summary with include alerts', () => {
  it('a renamed member under a quiet envelope: no check mark, the list could not be loaded', async () => {
    serve('ar', indexBody('ar', [member('ar', 'x-1', 'entry')]));

    const text = await summaryText('ar');

    expect(indexRequests('ar')).toBe(1);
    expect(text).toContain(notLoadedCaveat('ar'));
    expect(text).toContain(notLoadedHeadline('ar'));
    expect(text).not.toContain('✅');
    expect(text).not.toContain('(unavailable)');
    expectGoogleUntouched();
  });

  it('control: the member under its own name and in force renders the warning', async () => {
    serve('ar', indexBody('ar', [member('ar', 'x-1')]), {
      [docUrl('ar', 'x-1')]: capDoc('ar', 'x-1', ACTIVE)
    });

    const text = await summaryText('ar');

    expect(text).toContain('⚠️ **1 active warning matched to your location**\n');
    expect(text).not.toContain('could not be loaded');
    expect(text).not.toContain('✅');
    expectGoogleUntouched();
  });

  it('control: a quiet member-less envelope renders the all-clear', async () => {
    serve('ar', indexBody('ar', []));

    const text = await summaryText('ar');

    expect(text).toContain(allClear('ar'));
    expect(text).not.toContain('could not be loaded');
    expectGoogleUntouched();
  });
});
