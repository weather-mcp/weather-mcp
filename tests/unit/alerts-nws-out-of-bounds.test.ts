/**
 * get_alerts at a point NWS refuses as outside its alert area (plan-nws-out-of-bounds-alerts T3).
 *
 * Every row drives a real NOAAService through a by-URL stub adapter, so the real response
 * interceptor (`handleError`), the real classifier (`nwsOutOfBounds.ts`) and the cached verdict
 * run (G70). `/points/…` answers 404 at Midway, as measured live (evidence
 * `.devdocs/reports/row-220-midway-probe-2026-12-05/points_28.2072_-177.3735.json`), and
 * `/alerts/active?point=…` answers the committed Midway 400 (T1 fixture).
 *
 * The refusal renders a not-covered answer: not an error, not an all-clear, no Google call.
 * Every other NOAA failure still fails the call (fail closed). The served-path literals at the
 * bottom were captured on the unmodified handler (c43190b9) before the change and pass unedited.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AxiosInstance } from 'axios';
import { AxiosError } from 'axios';
// axios's own unsafe subpath export, as tests/helpers/stubAdapter.ts uses it
import settle from 'axios/unsafe/core/settle.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import { InvalidLocationError } from '../../src/errors/ApiError.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';

// The served-path literal locks stub the time formatter, so they depend on no locale or ICU
// version (G75).
vi.mock('../../src/utils/timezone.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils/timezone.js')>();
  return {
    ...actual,
    formatInTimezoneWithZone: (...args: Parameters<typeof actual.formatInTimezoneWithZone>): string =>
      `<${String(args[0])} @ ${String(args[1])}>`,
  };
});

const refusalBody: unknown = JSON.parse(
  readFileSync(new URL('../fixtures/nws-alerts-out-of-bounds-400.json', import.meta.url), 'utf8')
);

type Answer = { status: number; data?: unknown } | { code: string };

const MIDWAY = { latitude: 28.2072, longitude: -177.3735 };
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };
const GUAM = { latitude: 13.4443, longitude: 144.7937 };
const KANSAS_CITY = { latitude: 39.0997, longitude: -94.5786 };

const POINTS_404 = {
  status: 404,
  data: {
    type: 'https://api.weather.gov/problems/InvalidPoint',
    title: 'Data Unavailable For Requested Point',
    status: 404,
    detail: 'Unable to provide data for requested point 28.2072,-177.3735',
  },
};

/** The exact not-covered answer at a coordinate point (plan, Settled grain). */
function notCoveredText(lat: number, lon: number): string {
  return (
    '# Weather Alerts\n\n' +
    `**Location:** ${lat.toFixed(4)}, ${lon.toFixed(4)}\n\n` +
    'The National Weather Service answered that this point is outside its alert area. ' +
    'No other official alert source was checked for this answer.\n\n' +
    '⚠️ **This is not an all-clear.** This answer cannot tell you whether alerts are in effect at this point.\n\n' +
    'Official warnings of many countries are on a map of the World Meteorological Organization: https://severeweather.wmo.int. Not every country takes part, so an empty map is not an all-clear.\n\n' +
    '---\n' +
    '*Data source: NOAA National Weather Service*\n'
  );
}

const clientOf = (svc: NOAAService): AxiosInstance =>
  (svc as unknown as { client: AxiosInstance }).client;

/** A stub adapter that answers by request URL and records every URL it sees. */
function serveByUrl(svc: NOAAService, answerFor: (url: string) => Answer): string[] {
  const urls: string[] = [];
  clientOf(svc).defaults.adapter = (config) =>
    new Promise((resolve, reject) => {
      const url = config.url ?? '';
      urls.push(url);
      const answer = answerFor(url);
      if ('code' in answer) {
        reject(new AxiosError(`connect ${answer.code}`, answer.code, config));
        return;
      }
      settle(resolve, reject, {
        status: answer.status,
        statusText: '',
        headers: {},
        data: answer.data,
        config,
        request: {},
      });
    });
  return urls;
}

/** Midway as measured: /points 404, alerts the given answer. */
function midwayAnswers(alerts: Answer): (url: string) => Answer {
  return (url) => (url.startsWith('/points/') ? POINTS_404 : alerts);
}

function makeGoogle(): GoogleWeatherService & {
  isKeyAvailable: ReturnType<typeof vi.fn>;
  getPublicAlerts: ReturnType<typeof vi.fn>;
} {
  return {
    isKeyAvailable: vi.fn(() => true),
    getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true })),
  } as unknown as GoogleWeatherService & {
    isKeyAvailable: ReturnType<typeof vi.fn>;
    getPublicAlerts: ReturnType<typeof vi.fn>;
  };
}

function makeGeoMet(): GeoMetService & { getAlerts: ReturnType<typeof vi.fn> } {
  return { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService & {
    getAlerts: ReturnType<typeof vi.fn>;
  };
}

function nominatim(code: string | null): Pick<NominatimService, 'reverseCountry'> & {
  reverseCountry: ReturnType<typeof vi.fn>;
} {
  return { reverseCountry: vi.fn(async () => code) } as unknown as Pick<NominatimService, 'reverseCountry'> & {
    reverseCountry: ReturnType<typeof vi.fn>;
  };
}

const locationStore = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const geocoding = {} as GeocodingService;

interface CallOptions {
  reverse?: string | null;
  knownCountryCode?: string;
  google?: GoogleWeatherService;
  geoMet?: GeoMetService;
  args?: Record<string, unknown>;
}

function callAlerts(
  noaa: NOAAService,
  point: { latitude: number; longitude: number },
  opts: CallOptions = {}
) {
  return handleGetAlerts(
    { ...point, ...(opts.args ?? {}) },
    noaa,
    locationStore,
    geocoding,
    undefined, // meteoAlarm
    opts.geoMet,
    opts.reverse === undefined ? undefined : nominatim(opts.reverse),
    opts.google,
    undefined, // nationalCap
    undefined, // jma
    opts.knownCountryCode
  );
}

function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content[0]?.text ?? '';
}

let infoSpy: MockInstance<typeof logger.info>;
let warnSpy: MockInstance<typeof logger.warn>;
let errorSpy: MockInstance<typeof logger.error>;
const cacheWas = CacheConfig.enabled;

beforeEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = true;
  infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = cacheWas;
  vi.restoreAllMocks();
});

function expectNoAllClearOrOutageWords(text: string): void {
  for (const word of ['not yet available', 'unavailable', '✅', 'No active weather alerts']) {
    expect(text).not.toContain(word);
  }
}

describe('get_alerts at Midway, where NWS answers the point is outside its alert area', () => {
  it.each([
    ['Nominatim answers us', { reverse: 'us' }],
    ['a known country code US (saved location / summary)', { knownCountryCode: 'US' }],
  ] as Array<[string, CallOptions]>)('renders the not-covered answer (%s)', async (_label, opts) => {
    const noaa = new NOAAService();
    const google = makeGoogle();
    const urls = serveByUrl(noaa, midwayAnswers({ status: 400, data: refusalBody }));

    const result = await callAlerts(noaa, MIDWAY, { ...opts, google });
    const text = textOf(result);

    expect('isError' in result).toBe(false);
    expect(text).toBe(notCoveredText(MIDWAY.latitude, MIDWAY.longitude));
    expect(text).toContain(
      'The National Weather Service answered that this point is outside its alert area.'
    );
    expect(text).toContain('⚠️ **This is not an all-clear.**');
    expectNoAllClearOrOutageWords(text);

    // Design §2: NWS is the authority here; no other source is tried, key or no key.
    expect(google.getPublicAlerts).not.toHaveBeenCalled();

    expect(urls.filter((u) => u.startsWith('/alerts/active?point='))).toEqual([
      '/alerts/active?point=28.2072,-177.3735',
    ]);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalledTimes(1);
    expect(infoSpy).toHaveBeenCalledWith('NWS alerts: point is outside the NWS alert area', {
      service: 'NOAA',
      status: 400,
    });
  });

  it('active_only false (the /alerts?point= path) renders the same answer', async () => {
    const noaa = new NOAAService();
    const urls = serveByUrl(noaa, midwayAnswers({ status: 400, data: refusalBody }));
    const result = await callAlerts(noaa, MIDWAY, { reverse: 'us', args: { active_only: false } });
    expect('isError' in result).toBe(false);
    expect(textOf(result)).toBe(notCoveredText(MIDWAY.latitude, MIDWAY.longitude));
    expect(urls).toContain('/alerts?point=28.2072,-177.3735');
  });

  it('a second call within the TTL renders the same answer from the cached verdict, with no log line', async () => {
    const noaa = new NOAAService();
    const urls = serveByUrl(noaa, midwayAnswers({ status: 400, data: refusalBody }));
    await callAlerts(noaa, MIDWAY, { reverse: 'us' });
    infoSpy.mockClear();
    const second = await callAlerts(noaa, MIDWAY, { reverse: 'us' });
    expect(textOf(second)).toBe(notCoveredText(MIDWAY.latitude, MIDWAY.longitude));
    expect(urls.filter((u) => u.startsWith('/alerts/'))).toHaveLength(1);
    expect(infoSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a saved location keeps its name line above the same answer', async () => {
    const noaa = new NOAAService();
    serveByUrl(noaa, midwayAnswers({ status: 400, data: refusalBody }));
    const store = {
      get: vi.fn(() => ({
        name: 'Midway Atoll',
        latitude: MIDWAY.latitude,
        longitude: MIDWAY.longitude,
        country_code: 'US',
      })),
    } as unknown as LocationStore;
    const result = await handleGetAlerts({ location_name: 'midway' }, noaa, store, geocoding);
    expect('isError' in result).toBe(false);
    expect(textOf(result)).toBe(
      '**Location:** midway (28.2072, -177.3735)\n\n' +
        notCoveredText(MIDWAY.latitude, MIDWAY.longitude)
    );
  });

  describe('fail closed: every other NOAA failure still fails the call', () => {
    it.each([
      ['another detail', { ...(refusalBody as object), detail: 'Parameter "point" is invalid: bad format' }],
      ['no type', { ...(refusalBody as object), type: undefined }],
    ])('a 400 with %s rejects with InvalidLocationError', async (_label, body) => {
      const noaa = new NOAAService();
      const google = makeGoogle();
      serveByUrl(noaa, midwayAnswers({ status: 400, data: body }));
      await expect(callAlerts(noaa, MIDWAY, { reverse: 'us', google })).rejects.toBeInstanceOf(
        InvalidLocationError
      );
      expect(google.getPublicAlerts).not.toHaveBeenCalled();
    });
  });
});

describe('Toronto (rev 1, codex-R1): the no-country NOAA fallback and the paired ca → GeoMet route', () => {
  it('no country: the CONUS box routes to NOAA, which refuses; the NWS-scoped disclosure renders and nothing else is called', async () => {
    const noaa = new NOAAService();
    const google = makeGoogle();
    const geoMet = makeGeoMet();
    const urls = serveByUrl(noaa, (url) =>
      url.startsWith('/points/') ? POINTS_404 : { status: 400, data: refusalBody }
    );

    const result = await callAlerts(noaa, TORONTO, { reverse: null, google, geoMet });
    const text = textOf(result);

    expect('isError' in result).toBe(false);
    expect(text).toBe(
      notCoveredText(TORONTO.latitude, TORONTO.longitude).replace(
        'No other official alert source was checked for this answer.\n\n⚠️ **This is not an all-clear.** This answer cannot tell you whether alerts are in effect at this point.',
        'This is not an all-clear.'
      )
    );
    expect(text).toContain('The National Weather Service answered that this point is outside its alert area. This is not an all-clear.');
    expectNoAllClearOrOutageWords(text);
    expect(geoMet.getAlerts).not.toHaveBeenCalled();
    expect(google.getPublicAlerts).not.toHaveBeenCalled();
    expect(urls).toContain('/alerts/active?point=43.6532,-79.3832');
  });

  it('country ca: GeoMet is selected and NOAA alerts is never called', async () => {
    const noaa = new NOAAService();
    const google = makeGoogle();
    const geoMet = makeGeoMet();
    const urls = serveByUrl(noaa, () => ({ status: 400, data: refusalBody }));
    const getAlertsSpy = vi.spyOn(noaa, 'getAlerts');

    const result = await callAlerts(noaa, TORONTO, { reverse: 'ca', google, geoMet });

    expect(geoMet.getAlerts).toHaveBeenCalledTimes(1);
    expect(getAlertsSpy).not.toHaveBeenCalled();
    expect(urls).toEqual([]);
    expect(google.getPublicAlerts).not.toHaveBeenCalled();
    expect(textOf(result)).not.toContain('National Weather Service answered');
  });
});

// ---------------------------------------------------------------------------
// Lock-before-change: the served NOAA paths render exactly as on main. Captured on c43190b9
// (unmodified alertsHandler.ts) before the change; must pass unedited.
// ---------------------------------------------------------------------------

const UPDATED = '2026-12-05T12:00:00Z';
const ONE_ALERT = {
  type: 'FeatureCollection',
  updated: UPDATED,
  features: [
    {
      properties: {
        event: 'High Surf Advisory',
        headline: 'High Surf Advisory issued December 5 at 4:00AM ChST',
        severity: 'Moderate',
        urgency: 'Expected',
        certainty: 'Likely',
        areaDesc: 'Guam',
        effective: '2026-12-05T04:00:00+10:00',
        expires: '2026-12-06T18:00:00+10:00',
        instruction: 'Remain out of the water.',
        response: 'Avoid',
        senderName: 'NWS Tiyan GU',
      },
    },
  ],
};
const EMPTY = { type: 'FeatureCollection', updated: UPDATED, features: [] };

function servedNoaa(collection: unknown, timeZone: string): { noaa: NOAAService; urls: string[] } {
  const noaa = new NOAAService();
  vi.spyOn(noaa, 'getStations').mockResolvedValue({
    features: [{ properties: { timeZone } }],
  } as unknown as Awaited<ReturnType<NOAAService['getStations']>>);
  const urls = serveByUrl(noaa, () => ({ status: 200, data: collection }));
  return { noaa, urls };
}

// Captured on c43190b9
const EXPECTED_GUAM_EMPTY =
  "# Weather Alerts\n\n**Location:** 13.4443, 144.7937\n**Status:** Active alerts only\n**Updated:** <2026-12-05T12:00:00Z @ Pacific/Guam>\n\n✅ **No active weather alerts for this location.**\n\nThe area is currently clear of weather warnings, watches, and advisories.\n\n---\n*Data source: NOAA National Weather Service*\n";
// Captured on c43190b9
const EXPECTED_GUAM_ONE =
  "# Weather Alerts\n\n**Location:** 13.4443, 144.7937\n**Status:** Active alerts only\n**Updated:** <2026-12-05T12:00:00Z @ Pacific/Guam>\n\n⚠️ **1 active alert found**\n\n🟡 **High Surf Advisory**\n\n---\n**Headline:** High Surf Advisory issued December 5 at 4:00AM ChST\n\n**Severity:** Moderate | **Urgency:** Expected | **Certainty:** Likely\n**Area:** Guam\n**Effective:** <2026-12-05T04:00:00+10:00 @ Pacific/Guam>\n**Expires:** <2026-12-06T18:00:00+10:00 @ Pacific/Guam>\n\n**Instructions:**\n```\nRemain out of the water.\n```\n\n**Recommended Response:** Avoid\n**Sender:** NWS Tiyan GU\n\n*Showing standard detail. Use detail=\"full\" for complete alert descriptions.*\n\n---\n*Data source: NOAA National Weather Service*\n";
// Captured on c43190b9
const EXPECTED_KC_EMPTY =
  "# Weather Alerts\n\n**Location:** 39.0997, -94.5786\n**Status:** Active alerts only\n**Updated:** <2026-12-05T12:00:00Z @ America/Chicago>\n\n✅ **No active weather alerts for this location.**\n\nThe area is currently clear of weather warnings, watches, and advisories.\n\n---\n*Data source: NOAA National Weather Service*\n";
// Captured on c43190b9
const EXPECTED_KC_ONE =
  "# Weather Alerts\n\n**Location:** 39.0997, -94.5786\n**Status:** Active alerts only\n**Updated:** <2026-12-05T12:00:00Z @ America/Chicago>\n\n⚠️ **1 active alert found**\n\n🟡 **High Surf Advisory**\n\n---\n**Headline:** High Surf Advisory issued December 5 at 4:00AM ChST\n\n**Severity:** Moderate | **Urgency:** Expected | **Certainty:** Likely\n**Area:** Guam\n**Effective:** <2026-12-05T04:00:00+10:00 @ America/Chicago>\n**Expires:** <2026-12-06T18:00:00+10:00 @ America/Chicago>\n\n**Instructions:**\n```\nRemain out of the water.\n```\n\n**Recommended Response:** Avoid\n**Sender:** NWS Tiyan GU\n\n*Showing standard detail. Use detail=\"full\" for complete alert descriptions.*\n\n---\n*Data source: NOAA National Weather Service*\n";

describe('served NOAA paths are unchanged (lock captured before the change)', () => {
  it.each([
    ['Guam, empty', GUAM, 'gu', EMPTY, 'Pacific/Guam', EXPECTED_GUAM_EMPTY],
    ['Guam, one alert', GUAM, 'gu', ONE_ALERT, 'Pacific/Guam', EXPECTED_GUAM_ONE],
    ['Kansas City, empty', KANSAS_CITY, 'us', EMPTY, 'America/Chicago', EXPECTED_KC_EMPTY],
    ['Kansas City, one alert', KANSAS_CITY, 'us', ONE_ALERT, 'America/Chicago', EXPECTED_KC_ONE],
  ] as const)('%s', async (_label, point, country, collection, zone, expected) => {
    const { noaa } = servedNoaa(collection, zone);
    const result = await callAlerts(noaa, point, { reverse: country, google: makeGoogle() });
    expect('isError' in result).toBe(false);
    expect(textOf(result)).toBe(expected);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
