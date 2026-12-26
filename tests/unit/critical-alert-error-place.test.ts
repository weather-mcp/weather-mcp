/**
 * A failed forecast or observation keeps the place under the banner that its error carries (D2 of
 * the small-faults-1226 design). The text is read at the handler, before the dispatch adds the error
 * message. The banner of a request with coordinates has no place line, so it is the measure: a name
 * adds the place line to it and changes nothing else.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/handlers/spcOutlookLine.js', () => ({ resolveSpcOutlookLines: vi.fn().mockResolvedValue('') }));

import { criticalAlertBannerFromError } from '../../src/handlers/criticalAlertBanner.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { resolveSpcOutlookLines } from '../../src/handlers/spcOutlookLine.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { clearCityGeocodeCache } from '../../src/utils/locationResolver.js';
import { noaaEmptyForecastError } from '../../src/utils/noaaProductFailure.js';
import { textOf } from '../helpers/toolResult.js';

// The literals below name `get_alerts` (G360).
vi.hoisted(() => { process.env.ENABLED_TOOLS = 'all'; });

const NONE = {} as never;
const POINT = { latitude: 42.9634, longitude: -85.6681 };
const NAMED = { city_name: 'Grand Rapids, Michigan' };
const PLACE = '**Location:** Grand Rapids, Michigan, United States (42.9634, -85.6681)\n\n';
const SPC_LINE = '⛈️ **SPC convective outlook:** Enhanced Risk (level 3 of 5), today';
const MISSING =
  '*There is no NOAA forecast to show, so any NWS snow and ice amounts are not shown either. That is not an all-clear. Call get_alerts for official warnings, and see https://www.weather.gov for the NWS forecast.*\n\n';

type Fn = (...args: unknown[]) => unknown;
const rejects = (error: () => Error): Fn => async () => { throw error(); };
const down = rejects(() => new ServiceUnavailableError('NOAA', 'NOAA API is currently unavailable'));

const TORNADO = {
  event: 'Tornado Warning', severity: 'Extreme', urgency: 'Immediate', certainty: 'Observed', response: 'Shelter',
  senderName: 'NWS Grand Rapids MI', expires: '2026-12-25T11:15:00-05:00',
};
const alerts = (...properties: object[]): Fn =>
  async () => ({ type: 'FeatureCollection', features: properties.map(p => ({ properties: p })) });

const geocoder = (extra: object = {}) => ({
  geocode: async () => [{ ...POINT, display_name: 'Grand Rapids, Michigan, United States', country_code: 'us' }],
  ...extra,
});

/** What the error of a call carries, `''` for nothing. */
async function carried(call: Promise<unknown>): Promise<string> {
  const error = await call.then(() => { throw new Error('the call did not fail'); }, (e: unknown) => e);
  expect((error as Error).message).not.toBe('the call did not fail');
  return criticalAlertBannerFromError(error);
}

const forecast = (args: object, getAlerts: Fn, noaa: Record<string, Fn> = { getPointData: down }, geo: object = geocoder()) =>
  carried(handleGetForecast(
    args, { ...noaa, getAlerts } as never, NONE, NONE, geo as never, undefined, undefined, true, undefined, NONE
  ));

const conditions = (args: object, getAlerts: Fn) =>
  carried(handleGetCurrentConditions(
    args, { getPointData: down, getStations: down, getCurrentConditions: down, getAlerts } as never,
    NONE, NONE, NONE, geocoder() as never, undefined, undefined, true
  ));

const emptyForecast: Record<string, Fn> = {
  getPointData: async () => ({ properties: { gridId: 'GRR', gridX: 1, gridY: 1, timeZone: 'America/Detroit' } }),
  getForecast: rejects(noaaEmptyForecastError),
};

const countOf = (text: string, part: string): number => text.split(part).length - 1;

beforeEach(() => {
  clearCityGeocodeCache();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2026-12-25T15:00:00Z'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each([
  ['get_forecast', forecast, {}],
  ['get_forecast, minutely', forecast, { granularity: 'minutely' }],
  ['get_current_conditions', conditions, {}],
  ['get_current_conditions, source "metar"', conditions, { source: 'metar' }],
] as const)('%s fails', (_title, ask, args) => {
  it('with a banner: the banner, then the place that the name matched, once', async () => {
    const banner = await ask({ ...POINT, ...args }, alerts(TORNADO));
    expect(banner.startsWith('🚨 **LIFE-THREATENING WEATHER ALERT IN EFFECT: Tornado Warning**')).toBe(true);
    expect(banner.endsWith('\n\n---\n\n')).toBe(true);
    // Coordinates: the caller knows the place, so there is no line, as on a forecast that worked.
    expect(banner).not.toContain('**Location:**');

    expect(await ask({ ...NAMED, ...args }, alerts(TORNADO))).toBe(`${banner}${PLACE}`);
  });

  it('with no banner: the error carries nothing', async () => {
    expect(await ask({ ...NAMED, ...args }, alerts())).toBe('');
    expect(await ask({ ...POINT, ...args }, alerts())).toBe('');
  });
});

describe('get_forecast: what else can stand above the error', () => {
  const empty = { ...NAMED, source: 'noaa' };

  it('an empty NOAA forecast, no banner: the place, then the line on what is missing', async () => {
    expect(await forecast(empty, alerts(), emptyForecast)).toBe(`${PLACE}${MISSING}`);
  });

  it('an empty NOAA forecast for coordinates: no place', async () => {
    expect(await forecast({ ...POINT, source: 'noaa' }, alerts(), emptyForecast)).toBe(MISSING);
  });

  it('an empty NOAA forecast with a banner: banner, place, SPC line, the line on what is missing', async () => {
    const banner = await forecast(POINT, alerts(TORNADO));
    vi.mocked(resolveSpcOutlookLines).mockResolvedValueOnce(`${SPC_LINE}\n`);
    expect(await forecast(empty, alerts(TORNADO), emptyForecast)).toBe(`${banner}${PLACE}${SPC_LINE}\n\n${MISSING}`);
  });

  it('a test message in place of a banner, and a name that other towns share', async () => {
    const getAlerts = alerts({ ...TORNADO, status: 'Test' });
    const notice = await forecast(POINT, getAlerts);
    expect(notice).toContain('NOT A REAL ALERT');
    const shared = geocoder({
      findOtherPlaces: async () => ({ places: ['Grand Rapids, Manitoba, Canada'], more: false }),
    });
    expect(await forecast({ city_name: 'Grand Rapids' }, getAlerts, undefined, shared)).toBe(
      `${notice}${PLACE}*This answer is only for the place above. The same name is also: Grand Rapids, Manitoba, Canada. If you mean one of them, add the country to the name.*\n\n`
    );
  });

  it('the server default says that it is one', async () => {
    vi.stubEnv('WEATHER_DEFAULT_LOCATION', 'Grand Rapids, Michigan');
    const banner = await forecast(POINT, alerts(TORNADO));
    const store = { get: () => undefined, getAll: () => ({}) } as never;
    const text = await carried(handleGetForecast(
      {}, { getPointData: down, getAlerts: alerts(TORNADO) } as never, NONE, store, geocoder() as never,
      undefined, undefined, true
    ));
    expect(text).toBe(`${banner}${PLACE.trimEnd()} — server default\n\n`);
  });
});

describe('get_weather_summary with a failed forecast', () => {
  it('names the place once, in its own header', async () => {
    const text = textOf(await handleGetWeatherSummary(
      { ...NAMED, source: 'noaa', include: ['forecast'] },
      { ...emptyForecast, getAlerts: alerts(TORNADO) } as never,
      NONE, NONE, NONE, geocoder() as never,
      undefined, undefined, undefined, undefined, undefined, undefined, true
    ));
    const [header, section] = text.split('## forecast (unavailable)');
    expect(text.startsWith('🚨')).toBe(true);
    expect(countOf(header, PLACE)).toBe(1);
    expect(section).toContain('any NWS snow and ice amounts are not shown either');
    expect(countOf(text, '**Location:**')).toBe(1);
  });
});
