/**
 * get_alerts after a failed country lookup, at a point NWS refuses as outside its alert area
 * (plan-lookup-failed-alerts-fallthrough T2).
 *
 * Every row drives a real NOAAService through a by-URL stub adapter (G70), so the real response
 * interceptor and the real refusal classifier run. The failed lookup is the live failure shape
 * (G48): a `reverseCountry` that rejects with ServiceUnavailableError, and row 1 also runs a real
 * NominatimService whose adapter settles a 629. The note literals are asserted as text because the
 * handler's constants are module-private.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AxiosInstance } from 'axios';
// axios's own unsafe subpath export, as tests/helpers/stubAdapter.ts uses it
import settle from 'axios/unsafe/core/settle.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { NOAAService } from '../../src/services/noaa.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { GoogleWeatherKeyRejectedError } from '../../src/services/googleWeather.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { GoogleWeatherAlert } from '../../src/types/googleWeather.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';

// Stub the time formatter so served-path text depends on no locale or ICU version (G75).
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

type Answer = { status: number; data?: unknown };
type Point = { latitude: number; longitude: number };

const TORONTO: Point = { latitude: 43.6532, longitude: -79.3832 };
const SEATTLE: Point = { latitude: 47.6062, longitude: -122.3321 };
const MIDWAY: Point = { latitude: 28.2072, longitude: -177.3735 };

const LOOKUP_FAILED_NOTE =
  '*Note: the country lookup service was unavailable, so routing fell back to coordinate checks.*';
const NWS_REFUSED_GOOGLE_NOTE =
  '*Note: the National Weather Service answered that this point is outside its alert area, so the Google Weather API was asked instead.*';
const HISTORICAL_NOTE =
  '*Note: historical alerts are not available for this region — showing current alerts only.*';
const GOOGLE_ATTRIBUTION = 'Source: Includes weather data from Google';

const POINTS_404: Answer = {
  status: 404,
  data: {
    type: 'https://api.weather.gov/problems/InvalidPoint',
    title: 'Data Unavailable For Requested Point',
    status: 404,
    detail: 'Unable to provide data for requested point',
  },
};

/** The parent lock's refusal text, with the lookup-failed note after the location line when asked. */
function notCoveredText(point: Point, withLookupNote: boolean): string {
  return (
    '# Weather Alerts\n\n' +
    `**Location:** ${point.latitude.toFixed(4)}, ${point.longitude.toFixed(4)}\n\n` +
    (withLookupNote ? `${LOOKUP_FAILED_NOTE}\n\n` : '') +
    'The National Weather Service answered that this point is outside its alert area. ' +
    'No other official alert source was checked for this answer.\n\n' +
    '⚠️ **This is not an all-clear.** This answer cannot tell you whether alerts are in effect at this point.\n\n' +
    'Official warnings of many countries are on a map of the World Meteorological Organization: https://severeweather.wmo.int. Not every country takes part, so an empty map is not an all-clear.\n\n' +
    '---\n' +
    '*Data source: NOAA National Weather Service*\n'
  );
}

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

function answeringLookup(code: string | null): { reverseCountry: ReturnType<typeof vi.fn> } {
  return { reverseCountry: vi.fn(async () => code) };
}

const locationStore = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const geocoding = {} as GeocodingService;

type Result = Awaited<ReturnType<typeof handleGetAlerts>>;

function callAlerts(
  noaa: NOAAService,
  point: Point,
  lookup: { reverseCountry: unknown },
  google: GoogleWeatherService | undefined,
  args: Record<string, unknown>,
  knownCountryCode: string | undefined
): Promise<Result> {
  return handleGetAlerts(
    { ...point, ...args },
    noaa,
    locationStore,
    geocoding,
    undefined, // meteoAlarm
    undefined, // geoMet
    lookup as unknown as NominatimService,
    google,
    undefined, // nationalCap
    undefined, // jma
    knownCountryCode
  );
}

const textOf = (result: Result): string => result.content[0]?.text ?? '';

const cacheWas = CacheConfig.enabled;

beforeEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = true;
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = cacheWas;
  vi.restoreAllMocks();
});

describe('failed country lookup, NWS refuses the point, keyed Google', () => {
  it('row 1: Google answers; both notes in order below the location line', async () => {
    const { noaa, urls } = refusingNoaa();
    const stations = vi.spyOn(noaa, 'getStations');
    const google = makeGoogle({ keyAvailable: true, alerts: [ONE_GOOGLE_ALERT], covered: true, error: undefined });
    const result = await callAlerts(noaa, TORONTO, failingLookup(), google, {}, undefined);
    const text = textOf(result);

    // codex-B1: the alerts verdict is read first, and the station-timezone lookup (which only
    // the served render reads) never runs ahead of the Google fall-through, so it spends none
    // of Google's tool budget.
    expect(urls).toEqual(['/alerts/active?point=43.6532,-79.3832']);
    expect(stations).not.toHaveBeenCalled();

    expect(google.getPublicAlerts).toHaveBeenCalledTimes(1);
    expect(text.startsWith('# Weather Alerts\n\n**Location:** 43.6532, -79.3832\n\n')).toBe(true);
    const lookupAt = text.indexOf(LOOKUP_FAILED_NOTE);
    const refusedAt = text.indexOf(NWS_REFUSED_GOOGLE_NOTE);
    expect(lookupAt).toBeGreaterThan(text.indexOf('**Location:**'));
    expect(refusedAt).toBeGreaterThan(lookupAt);
    expect(text).toContain(GOOGLE_ATTRIBUTION);
    expect(text).toContain('Severe Thunderstorm Warning');
    expect(text).not.toContain('No other official alert source was checked');
    expect('isError' in result).toBe(false);
  });

  it('row 1b: the same through a real NominatimService that settles a 629', async () => {
    const { noaa } = refusingNoaa();
    const nominatim = new NominatimService();
    const nominatimUrls = serveByUrl(clientOf(nominatim), () => ({ status: 629, data: {} }));
    const google = makeGoogle({ keyAvailable: true, alerts: [ONE_GOOGLE_ALERT], covered: true, error: undefined });

    const result = await callAlerts(noaa, TORONTO, nominatim, google, {}, undefined);
    const text = textOf(result);

    expect(nominatimUrls.some((u) => u.startsWith('/reverse'))).toBe(true);
    expect(google.getPublicAlerts).toHaveBeenCalledTimes(1);
    expect(text.indexOf(NWS_REFUSED_GOOGLE_NOTE)).toBeGreaterThan(text.indexOf(LOOKUP_FAILED_NOTE));
    expect(text.indexOf(LOOKUP_FAILED_NOTE)).toBeGreaterThan(-1);
    expect(text).not.toContain('No other official alert source was checked');
    expect('isError' in result).toBe(false);
  });

  it('row 2: Google not covering the point renders the not-an-all-clear text plus both notes', async () => {
    const { noaa } = refusingNoaa();
    const google = makeGoogle({ keyAvailable: true, alerts: [], covered: false, error: undefined });
    const result = await callAlerts(noaa, TORONTO, failingLookup(), google, {}, undefined);
    const text = textOf(result);

    expect(text).toContain(LOOKUP_FAILED_NOTE);
    expect(text).toContain(NWS_REFUSED_GOOGLE_NOTE);
    expect(text).toContain('**this is not an all-clear**');
    expect(text).not.toContain('✅');
    expect('isError' in result).toBe(false);
  });

  it('row 3: active_only false puts the historical note after both notes', async () => {
    const { noaa, urls } = refusingNoaa();
    const google = makeGoogle({ keyAvailable: true, alerts: [ONE_GOOGLE_ALERT], covered: true, error: undefined });
    const result = await callAlerts(noaa, TORONTO, failingLookup(), google, { active_only: false }, undefined);
    const text = textOf(result);

    // codex-N1: refusingNoaa answers both alert URLs alike, so pin which one was asked.
    expect(urls.some((u) => u.startsWith('/alerts?point='))).toBe(true);
    expect(urls.some((u) => u.startsWith('/alerts/active'))).toBe(false);

    const a = text.indexOf(LOOKUP_FAILED_NOTE);
    const b = text.indexOf(NWS_REFUSED_GOOGLE_NOTE);
    const c = text.indexOf(HISTORICAL_NOTE);
    expect(a).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(a);
    expect(c).toBeGreaterThan(b);
  });
});

describe('failed country lookup, NWS refuses the point, no usable Google', () => {
  it('row 4: keyless renders the refusal with the lookup note and never asks Google', async () => {
    const { noaa, urls } = refusingNoaa();
    const google = makeGoogle({ keyAvailable: false, alerts: [], covered: true, error: undefined });
    const result = await callAlerts(noaa, TORONTO, failingLookup(), google, {}, undefined);

    // codex-B1: the refusal render reads no timezone, so no station lookup runs.
    expect(urls.some((u) => u.startsWith('/points/'))).toBe(false);

    expect(textOf(result)).toBe(notCoveredText(TORONTO, true));
    expect(google.getPublicAlerts).not.toHaveBeenCalled();
    expect('isError' in result).toBe(false);
  });

  it('row 5: no Google service wired renders the same text', async () => {
    const { noaa } = refusingNoaa();
    const result = await callAlerts(noaa, TORONTO, failingLookup(), undefined, {}, undefined);
    expect(textOf(result)).toBe(notCoveredText(TORONTO, true));
    expect('isError' in result).toBe(false);
  });
});

describe('row 6: a Google failure on the fall-through propagates (contract)', () => {
  it.each([
    ['a generic error', new Error('Google Weather API is unavailable')],
    ['a rejected key', new GoogleWeatherKeyRejectedError()],
  ])('%s rejects the call', async (_label, error) => {
    const { noaa } = refusingNoaa();
    const google = makeGoogle({ keyAvailable: true, alerts: [], covered: true, error });
    await expect(callAlerts(noaa, TORONTO, failingLookup(), google, {}, undefined)).rejects.toBe(error);
    expect(google.getPublicAlerts).toHaveBeenCalledTimes(1);
  });
});

describe('row 7: failed lookup, NWS serves the point', () => {
  it('the served answer carries the note between the header block and the all-clear; Google is not asked', async () => {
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
    const google = makeGoogle({ keyAvailable: true, alerts: [], covered: true, error: undefined });

    const result = await callAlerts(noaa, SEATTLE, failingLookup(), google, {}, undefined);

    // codex-B1: after a failed lookup the alerts verdict is read first; the station timezone,
    // read only by this served render, is fetched after it.
    expect(order).toEqual(['/alerts/active?point=47.6062,-122.3321', 'getStations']);

    expect(textOf(result)).toBe(
      '# Weather Alerts\n\n**Location:** 47.6062, -122.3321\n**Status:** Active alerts only\n' +
        '**Updated:** <2026-12-05T12:00:00Z @ America/Los_Angeles>\n\n' +
        `${LOOKUP_FAILED_NOTE}\n\n` +
        '✅ **No active weather alerts for this location.**\n\n' +
        'The area is currently clear of weather warnings, watches, and advisories.\n\n---\n' +
        '*Data source: NOAA National Weather Service*\n'
    );
    expect(google.getPublicAlerts).not.toHaveBeenCalled();
  });
});

describe('row 8: controls that keep the refusal', () => {
  it('Toronto, the lookup answers null, keyed: the parent refusal text, Google not called', async () => {
    const { noaa } = refusingNoaa();
    const google = makeGoogle({ keyAvailable: true, alerts: [ONE_GOOGLE_ALERT], covered: true, error: undefined });
    const result = await callAlerts(noaa, TORONTO, answeringLookup(null), google, {}, undefined);

    expect(textOf(result)).toBe(notCoveredText(TORONTO, false));
    expect(google.getPublicAlerts).not.toHaveBeenCalled();
  });

  it('Midway, a known country code and a lookup that is never called, keyed: refusal, Google not called', async () => {
    const { noaa, urls } = refusingNoaa();
    const google = makeGoogle({ keyAvailable: true, alerts: [ONE_GOOGLE_ALERT], covered: true, error: undefined });
    const lookup = failingLookup();
    const result = await callAlerts(noaa, MIDWAY, lookup, google, {}, 'US');

    // No failed lookup ⇒ the old request order: the station lookup, then the alerts request.
    expect(urls[0]?.startsWith('/points/')).toBe(true);
    expect(urls[urls.length - 1]?.startsWith('/alerts/active?point=')).toBe(true);
    expect(textOf(result)).toBe(notCoveredText(MIDWAY, false));
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
    expect(google.getPublicAlerts).not.toHaveBeenCalled();
  });
});
