/**
 * get_weather_summary after a failed country lookup, at a point NWS refuses as outside its alert
 * area (plan-lookup-failed-alerts-fallthrough T3, G19, G48, G70, G95).
 *
 * Runs the real `handleGetWeatherSummary` with the banner on (13th argument true, as production
 * passes it), so the banner and the shared lookup stand-in are live. Each row compares the
 * summary's alerts section with stand-alone `handleGetAlerts` at `detail: 'summary'` (G19).
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AxiosInstance } from 'axios';
// axios's own unsafe subpath export, as tests/helpers/stubAdapter.ts uses it
import settle from 'axios/unsafe/core/settle.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { NOAAService } from '../../src/services/noaa.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { GoogleWeatherAlert } from '../../src/types/googleWeather.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';

const refusalBody: unknown = JSON.parse(
  readFileSync(new URL('../fixtures/nws-alerts-out-of-bounds-400.json', import.meta.url), 'utf8')
);

type Answer = { status: number; data?: unknown };
type Point = { latitude: number; longitude: number };

const TORONTO: Point = { latitude: 43.6532, longitude: -79.3832 };
const SEATTLE: Point = { latitude: 47.6062, longitude: -122.3321 };

const LOOKUP_FAILED_NOTE =
  '*Note: the country lookup service was unavailable, so routing fell back to coordinate checks.*';
const NWS_REFUSED_GOOGLE_NOTE =
  '*Note: the National Weather Service answered that this point is outside its alert area, so the Google Weather API was asked instead.*';

const POINTS_404: Answer = {
  status: 404,
  data: {
    type: 'https://api.weather.gov/problems/InvalidPoint',
    title: 'Data Unavailable For Requested Point',
    status: 404,
    detail: 'Unable to provide data for requested point',
  },
};

/** A stub adapter that answers by request URL; every fixture is passed explicitly (G95). */
function serveByUrl(client: AxiosInstance, answerFor: (url: string) => Answer): string[] {
  const urls: string[] = [];
  client.defaults.adapter = (config) =>
    new Promise((resolve, reject) => {
      const url = config.url ?? '';
      urls.push(url);
      const answer = answerFor(url);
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

const clientOf = (svc: object): AxiosInstance =>
  (svc as unknown as { client: AxiosInstance }).client;

function refusingNoaa(): { noaa: NOAAService; urls: string[] } {
  const noaa = new NOAAService();
  const urls = serveByUrl(clientOf(noaa), (url) =>
    url.startsWith('/points/') ? POINTS_404 : { status: 400, data: refusalBody }
  );
  return { noaa, urls };
}

type GoogleFake = GoogleWeatherService & {
  isKeyAvailable: ReturnType<typeof vi.fn>;
  getPublicAlerts: ReturnType<typeof vi.fn>;
};

function makeGoogle(opts: {
  keyAvailable: boolean;
  alerts: GoogleWeatherAlert[];
  covered: boolean;
  error: Error | undefined;
}): GoogleFake {
  return {
    isKeyAvailable: vi.fn(() => opts.keyAvailable),
    getPublicAlerts: vi.fn(async () => {
      if (opts.error) {
        throw opts.error;
      }
      return { alerts: opts.alerts, covered: opts.covered };
    }),
  } as unknown as GoogleFake;
}

const ONE_GOOGLE_ALERT: GoogleWeatherAlert = {
  alertId: 'a1',
  alertTitle: { text: 'Severe Thunderstorm Warning', languageCode: 'en' },
  eventType: 'SEVERE_THUNDERSTORM',
  areaName: 'Greater Toronto Area',
  description: 'Damaging winds expected.',
  severity: 'SEVERE',
  urgency: 'IMMEDIATE',
  certainty: 'LIKELY',
  startTime: '2026-12-06T02:00:00Z',
  expirationTime: '2026-12-06T08:00:00Z',
  timezoneOffset: '-18000s',
  dataSource: { publisher: 'ECCC', name: 'Environment Canada', authorityUri: 'https://weather.gc.ca' },
};

function failingLookup(): { reverseCountry: ReturnType<typeof vi.fn> } {
  return {
    reverseCountry: vi.fn(async () => {
      throw new ServiceUnavailableError('Nominatim', 'Nominatim is currently unavailable');
    }),
  };
}

const textOf = (r: { content: Array<{ text?: string }> }): string => r.content[0]?.text ?? '';

const locationStore = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const geocoding = {} as GeocodingService;

function callSummary(
  noaa: NOAAService,
  lookup: { reverseCountry: unknown },
  google: GoogleWeatherService,
  point: Point = TORONTO
): Promise<Awaited<ReturnType<typeof handleGetWeatherSummary>>> {
  return handleGetWeatherSummary(
    { ...point, include: ['alerts'] },
    noaa,
    {} as never, // openMeteo — no section uses it
    {} as never, // ncei
    locationStore,
    geocoding,
    undefined, // meteoAlarmService
    undefined, // geoMetService
    lookup as unknown as NominatimService,
    google,
    undefined, // nationalCapService
    undefined, // jmaService
    true, // criticalAlertBanner, as weatherServer.ts passes it
    undefined // metnoService
  );
}

function callAlertsStandalone(
  noaa: NOAAService,
  lookup: { reverseCountry: unknown },
  google: GoogleWeatherService
): Promise<Awaited<ReturnType<typeof handleGetAlerts>>> {
  return handleGetAlerts(
    { ...TORONTO, detail: 'summary' },
    noaa,
    locationStore,
    geocoding,
    undefined, // meteoAlarm
    undefined, // geoMet
    lookup as unknown as NominatimService,
    google,
    undefined, // nationalCap
    undefined, // jma
    undefined // knownCountryCode
  );
}

let warnSpy: MockInstance<typeof logger.warn>;
const cacheWas = CacheConfig.enabled;

beforeEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = true;
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = cacheWas;
  vi.restoreAllMocks();
});

const summaryText = (r: { content: Array<{ text?: string }> }): string => r.content[0]?.text ?? '';

/**
 * The summary's one alerts section: the text between the header block (ending
 * `**Includes:** alerts` and its rule) and the composite footer's rule
 * (`weatherSummaryHandler.ts` frames each section as `trim()` + `\n\n---\n\n`).
 */
function alertsSection(summary: string): string {
  const head = '**Includes:** alerts\n\n---\n\n';
  const foot = '\n\n---\n\n*Composite summary.';
  const start = summary.indexOf(head);
  const end = summary.lastIndexOf(foot);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return summary.slice(start + head.length, end);
}
const lookupWarns = (): number =>
  warnSpy.mock.calls.filter((c) => String(c[0]).includes('Reverse country lookup failed')).length;

/** Stand-alone text with fresh fakes, so the summary run's cache and call counts are untouched. */
async function standaloneText(keyed: boolean, error: Error | undefined): Promise<string> {
  const { noaa } = refusingNoaa();
  const google = makeGoogle({ keyAvailable: keyed, alerts: [ONE_GOOGLE_ALERT], covered: true, error });
  return textOf(await callAlertsStandalone(noaa, failingLookup(), google));
}

describe('get_weather_summary, failed lookup, NWS refuses Toronto (banner on)', () => {
  it('row 1: keyed - section equals stand-alone, Google once, no banner, banner path live', async () => {
    const { noaa, urls } = refusingNoaa();
    const getAlertsSpy = vi.spyOn(noaa, 'getAlerts');
    const getStationsSpy = vi.spyOn(noaa, 'getStations');
    const lookup = failingLookup();
    const google = makeGoogle({ keyAvailable: true, alerts: [ONE_GOOGLE_ALERT], covered: true, error: undefined });
    const result = await callSummary(noaa, lookup, google);
    const text = summaryText(result);

    const alone = (await standaloneText(true, undefined)).trim();
    expect(alone).toContain(LOOKUP_FAILED_NOTE);
    expect(alone).toContain(NWS_REFUSED_GOOGLE_NOTE);
    // codex-M1: the whole section equals the stand-alone text — no appended or duplicated copy.
    expect(alertsSection(text)).toBe(alone);
    expect(text).not.toContain('No other official alert source was checked');
    // codex-B1: no station-timezone lookup ahead of (or instead of) the Google fall-through.
    expect(getStationsSpy).not.toHaveBeenCalled();
    expect(urls.some((u) => u.startsWith('/points/'))).toBe(false);
    expect(text).toContain(LOOKUP_FAILED_NOTE);
    expect(text).toContain(NWS_REFUSED_GOOGLE_NOTE);
    expect(google.getPublicAlerts).toHaveBeenCalledTimes(1);
    expect(text).not.toContain('LIFE-THREATENING');
    expect(text).not.toContain('## alerts (unavailable)');
    expect(text).not.toContain('✅');
    // The banner ran: its own NOAA alerts request happened, and the shared stand-in was used.
    expect(urls.filter((u) => u.startsWith('/alerts/active?point=')).length).toBeGreaterThanOrEqual(1);
    // Two getAlerts calls (banner, then section) prove the banner ran; with the banner off it is one.
    expect(getAlertsSpy).toHaveBeenCalledTimes(2);
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('row 2: keyless - section equals stand-alone (refusal plus lookup note)', async () => {
    const { noaa, urls } = refusingNoaa();
    const google = makeGoogle({ keyAvailable: false, alerts: [], covered: true, error: undefined });
    const text = summaryText(await callSummary(noaa, failingLookup(), google));

    const alone = (await standaloneText(false, undefined)).trim();
    expect(alone).toContain(LOOKUP_FAILED_NOTE);
    expect(alone).toContain('No other official alert source was checked');
    // codex-M1: the whole section equals the stand-alone text — no appended or duplicated copy.
    expect(alertsSection(text)).toBe(alone);
    expect(google.getPublicAlerts).not.toHaveBeenCalled();
    expect(text).not.toContain('✅');
    // codex-B1: the refusal render reads no timezone, so no station lookup runs.
    expect(urls.some((u) => u.startsWith('/points/'))).toBe(false);
  });

  it('row 3: keyed, Google rejects - the section is unavailable, never an all-clear', async () => {
    const { noaa } = refusingNoaa();
    const google = makeGoogle({
      keyAvailable: true,
      alerts: [],
      covered: true,
      error: new Error('Google Weather API is unavailable'),
    });
    const text = summaryText(await callSummary(noaa, failingLookup(), google));

    expect(text).toContain('## alerts (unavailable)');
    expect(text).not.toContain('✅');
    expect(text).not.toContain('No active weather alerts');
    expect(google.getPublicAlerts).toHaveBeenCalledTimes(1);
    // Stand-alone rejects with the same error the summary caught.
    await expect(standaloneText(true, new Error('Google Weather API is unavailable'))).rejects.toThrow(
      'Google Weather API is unavailable'
    );
  });

  it('row 4: the lookup is called once per summary and warns once', async () => {
    const { noaa, urls } = refusingNoaa();
    const getAlertsSpy = vi.spyOn(noaa, 'getAlerts');
    const lookup = failingLookup();
    const google = makeGoogle({ keyAvailable: true, alerts: [ONE_GOOGLE_ALERT], covered: true, error: undefined });
    await callSummary(noaa, lookup, google);

    // Banner and section both reached NOAA, yet the lookup ran once: the shared stand-in.
    expect(getAlertsSpy).toHaveBeenCalledTimes(2);
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
    expect(lookupWarns()).toBe(1);
    expect(urls.filter((u) => u.startsWith('/alerts/active?point=')).length).toBeGreaterThanOrEqual(1);
  });

  it('row 5: Seattle served after a failed lookup - the station lookup follows the section alerts request', async () => {
    const noaa = new NOAAService();
    const order: string[] = [];
    vi.spyOn(noaa, 'getStations').mockImplementation(async () => {
      order.push('getStations');
      return {
        features: [{ properties: { timeZone: 'America/Los_Angeles' } }],
      } as unknown as Awaited<ReturnType<NOAAService['getStations']>>;
    });
    serveByUrl(clientOf(noaa), (url) => {
      order.push(url);
      return {
        status: 200,
        data: { type: 'FeatureCollection', updated: '2026-12-05T12:00:00Z', features: [] },
      };
    });
    // Recorded at the method, not the URL: the section's alerts read may be a cache hit.
    const realGetAlerts = noaa.getAlerts.bind(noaa);
    const getAlertsSpy = vi.spyOn(noaa, 'getAlerts').mockImplementation(async (...args) => {
      order.push('getAlerts');
      return realGetAlerts(...args);
    });
    const google = makeGoogle({ keyAvailable: true, alerts: [], covered: true, error: undefined });
    const text = summaryText(await callSummary(noaa, failingLookup(), google, SEATTLE));

    // Banner and section both read the alerts verdict; the station lookup runs last, for the
    // served render only (codex-B1). The old order put it between the two.
    expect(getAlertsSpy).toHaveBeenCalledTimes(2);
    expect(order.filter((e) => e === 'getAlerts' || e === 'getStations')).toEqual([
      'getAlerts',
      'getAlerts',
      'getStations',
    ]);
    expect(order.filter((e) => e === 'getStations')).toHaveLength(1);
    expect(alertsSection(text)).toContain(LOOKUP_FAILED_NOTE);
    expect(alertsSection(text)).toContain('No active weather alerts for this location.');
    expect(google.getPublicAlerts).not.toHaveBeenCalled();
  });
});
