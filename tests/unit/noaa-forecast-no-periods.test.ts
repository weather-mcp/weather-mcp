/**
 * A NOAA forecast with no usable period is a failed forecast (T1 of
 * .devdocs/plan-noaa-forecast-gaps-impl.md; D1 and D2 of the design).
 *
 * The real `NOAAService` runs behind a mocked axios seam, so the real check, mark and cache
 * decide. The helpers are copied from `noaa-product-failure-routing.test.ts`, which is a lock.
 * One difference: `route` sends the body exactly as given, so a `null` body is tested as `null`
 * (G268). A fresh service for each test (G166).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Mock } from 'vitest';
import { AxiosError, AxiosHeaders } from 'axios';
import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return {
    ...actual,
    default: {
      ...actual.default,
      create: vi.fn(() => {
        let rejected: ((e: unknown) => unknown) | undefined;
        return {
          get: async (...args: unknown[]) => {
            try {
              return await mockGet(...args);
            } catch (e) {
              if (rejected !== undefined) return rejected(e);
              throw e;
            }
          },
          interceptors: {
            response: {
              use: (_ok: unknown, bad: (e: unknown) => unknown) => {
                rejected = bad;
              }
            }
          }
        };
      })
    }
  };
});

vi.mock('../../src/handlers/cpcOutlookSection.js', () => ({ resolveCpcOutlookSection: vi.fn().mockResolvedValue('') }));
vi.mock('../../src/handlers/spcOutlookLine.js', () => ({ resolveSpcOutlookLines: vi.fn().mockResolvedValue('') }));

import { resolveSpcOutlookLines } from '../../src/handlers/spcOutlookLine.js';
import { resolveCpcOutlookSection } from '../../src/handlers/cpcOutlookSection.js';
import type { CpcOutlookService } from '../../src/services/cpcOutlook.js';
import type { SpcService } from '../../src/services/spc.js';
import { CacheConfig } from '../../src/config/cache.js';
import { NOAAService } from '../../src/services/noaa.js';
import { handleGetForecast, METNO_BUDGET_RESERVE_MS } from '../../src/handlers/forecastHandler.js';
import { criticalAlertBannerFromError } from '../../src/handlers/criticalAlertBanner.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { logger } from '../../src/utils/logger.js';
import { isNoaaProductFailure } from '../../src/utils/noaaProductFailure.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { remainingToolBudgetMs, runWithToolBudget } from '../../src/utils/toolBudget.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MetnoService } from '../../src/services/metno.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type { MetnoDailyAggregate, MetnoDailyForecast } from '../../src/utils/metnoParse.js';
import { DataNotFoundError, ServiceUnavailableError, formatErrorForUser } from '../../src/errors/ApiError.js';
import { textOf } from '../helpers/toolResult.js';

const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };
/** Midnight in Seattle, so the hourly fixture's first hour is still ahead. */
const FIXED_NOW = new Date('2026-12-02T08:00:00Z');

const NO_PERIODS_TEXT =
  'NOAA returned no forecast periods for this location. Try again later, or use source "openmeteo".';
const PRODUCT_NOTE =
  '*NOAA could not provide its forecast for this location; showing Open-Meteo model data instead.*';
const PRODUCT_METNO_NOTE =
  '*NOAA could not provide its forecast for this location and Open-Meteo is not responding; showing MET Norway model data instead.*';
const COVERAGE_NOTE =
  '*NOAA does not cover this location; showing Open-Meteo model data instead.*';
const SERVICE_WARN = 'NOAA forecast has no usable period; not cached';

const SEATTLE_POINTS = {
  properties: { gridId: 'SEW', gridX: 124, gridY: 67, timeZone: 'America/Los_Angeles' },
};

const GOOD_PERIOD = {
  number: 1,
  name: 'Today',
  startTime: '2026-12-02T06:00:00-08:00',
  endTime: '2026-12-02T18:00:00-08:00',
  isDaytime: true,
  temperature: 45,
  temperatureUnit: 'F',
  windSpeed: '5 mph',
  windDirection: 'N',
  shortForecast: 'Sunny',
  detailedForecast: 'Sunny throughout.',
};

const withPeriods = (periods: unknown): unknown => ({ properties: { units: 'us', periods } });

/** [title, body, the `entries` field of the warn] */
const EMPTY_BODIES: Array<[string, unknown, number | null]> = [
  ['an empty list', withPeriods([]), 0],
  ['no periods', { properties: { units: 'us' } }, null],
  ['periods that are an object', withPeriods({}), null],
  ['a list of null', withPeriods([null]), 1],
  ['a list of a list', withPeriods([[]]), 1],
  ['a null temperature', withPeriods([{ ...GOOD_PERIOD, temperature: null }]), 1],
  ['a value object as temperature', withPeriods([{ ...GOOD_PERIOD, temperature: { unitCode: 'wmoUnit:degF', value: 45 } }]), 1],
  ['only a temperature with no unit', withPeriods([{ temperature: 45 }]), 1],
  ['no properties', {}, null],
  ['a null body', null, null],
  ['an empty string', '', null],
];

function httpError(status: number): AxiosError {
  const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
  const data = { title: 'Problem title', detail: 'Problem detail' };
  const response = { status, statusText: '', headers: {}, config, data } as AxiosResponse;
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response);
}

/** Route by URL, first match wins. A 200 sends `body` exactly as given: every row names one. */
function route(table: Array<[string, number, unknown]>): void {
  mockGet.mockImplementation((url: string) => {
    for (const [fragment, status, body] of table) {
      if (url.includes(fragment)) {
        return status === 200 ? Promise.resolve({ data: body }) : Promise.reject(httpError(status));
      }
    }
    return Promise.reject(new Error(`unrouted ${url}`));
  });
}

function buildOpenMeteoForecastResponse(): OpenMeteoForecastResponse {
  return {
    latitude: 47.61,
    longitude: -122.33,
    generationtime_ms: 0.1,
    utc_offset_seconds: -28800,
    timezone: 'America/Los_Angeles',
    timezone_abbreviation: 'PST',
    elevation: 56,
    daily: {
      time: ['2026-12-02', '2026-12-03'],
      temperature_2m_max: [48, 47],
      temperature_2m_min: [39, 38],
    },
    // Distinct from the daily block, so an hourly request that is answered daily cannot pass.
    hourly: {
      time: ['2026-12-02T00:00', '2026-12-02T01:00'],
      temperature_2m: [41, 40],
    },
  };
}

function buildMetnoAggregate(dayCount = 9): MetnoDailyAggregate {
  const days = Array.from({ length: dayCount }, (_, i): MetnoDailyForecast => {
    const date = `2026-12-${String(2 + i).padStart(2, '0')}`;
    return {
      date,
      startsAt: `${date}T00:00:00.000-08:00`,
      hoursCovered: 24,
      complete: true,
      temperatureMaxC: 9,
      temperatureMinC: 4,
      temperatureBasis: 'window',
      precipitationMm: 0,
      precipitationProbabilityMaxPct: 10,
      windSpeedMaxMps: 4,
      windFromDirectionDeg: 180,
      symbolCode: 'partlycloudy_day',
    };
  });
  return {
    timezone: 'America/Los_Angeles',
    elevationM: 56,
    days,
    completeDayCount: days.length,
    entriesSeen: days.length * 4,
    entriesAggregated: days.length * 4,
    entriesTrimmed: false,
  };
}

type AsyncMock = Mock<() => Promise<unknown>>;

interface Fakes {
  noaa: NOAAService;
  openMeteo: { getForecast: AsyncMock; getWeatherDescription: ReturnType<typeof vi.fn> };
  ncei: { isAvailable: ReturnType<typeof vi.fn> };
  metno: { getForecast: AsyncMock };
}

function buildFakes(): Fakes {
  return {
    noaa: new NOAAService({ maxRetries: 0 }),
    openMeteo: {
      getForecast: vi.fn<() => Promise<unknown>>().mockResolvedValue(buildOpenMeteoForecastResponse()),
      getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
    },
    ncei: { isAvailable: vi.fn().mockReturnValue(false) },
    metno: { getForecast: vi.fn<() => Promise<unknown>>().mockResolvedValue(buildMetnoAggregate()) },
  };
}

function callForecast(args: Record<string, unknown>, fakes: Fakes) {
  return handleGetForecast(
    args,
    fakes.noaa,
    fakes.openMeteo as unknown as OpenMeteoService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    fakes.ncei as unknown as NCEIService,
    undefined, // acisService
    undefined, // criticalAlertBanner
    fakes.metno as unknown as MetnoService
  );
}

function callSummary(args: Record<string, unknown>, fakes: Fakes) {
  return handleGetWeatherSummary(
    { ...args, include: ['forecast'] },
    fakes.noaa,
    fakes.openMeteo as unknown as OpenMeteoService,
    fakes.ncei as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    undefined, // meteoAlarmService
    undefined, // geoMetService
    undefined, // nominatimService
    undefined, // googleWeatherService
    undefined, // nationalCapService
    undefined, // jmaService
    undefined, // criticalAlertBanner
    fakes.metno as unknown as MetnoService
  );
}

/** The note's own line, two below the heading (G96). */
function lineUnderHeading(text: string, heading: string): string {
  const lines = text.split('\n');
  const idx = lines.findIndex(l => l.startsWith(heading));
  if (idx === -1) throw new Error(`heading ${heading} not found in render`);
  expect(lines[idx + 1]).toBe('');
  return lines[idx + 2] ?? '';
}

async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

function warnsOf(spy: { mock: { calls: unknown[][] } }, message: string): unknown[][] {
  return spy.mock.calls.filter(call => call[0] === message);
}

beforeEach(() => {
  mockGet.mockReset();
  vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// The service
// ---------------------------------------------------------------------------

const PRODUCTS = [
  ['daily', 'getForecast', '/forecast?'],
  ['hourly', 'getHourlyForecast', '/forecast/hourly?'],
] as const;

describe.each(PRODUCTS)('NOAAService — the %s forecast with no usable period', (product, method, path) => {
  it.each(EMPTY_BODIES)('%s: refused, marked, logged once, not retried and not cached', async (_title, body, entries) => {
    route([[path, 200, body]]);
    // The service's own retry count, so a retried refusal would show as extra requests.
    const service = new NOAAService();
    const warnSpy = vi.spyOn(logger, 'warn');

    const error = await caught(service[method]('SEW', 124, 67));

    expect(error).toBeInstanceOf(DataNotFoundError);
    expect((error as Error).message).toBe(NO_PERIODS_TEXT);
    expect(isNoaaProductFailure(error)).toBe(true);
    expect(wasLogged(error)).toBe(true);
    expect(mockGet).toHaveBeenCalledTimes(1);
    // Exact fields: no office, grid or place.
    expect(warnSpy.mock.calls).toEqual([
      [SERVICE_WARN, { service: 'NOAA', product, entries, securityEvent: true }],
    ]);

    await caught(service[method]('SEW', 124, 67));
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('one usable period among bad ones: resolved as sent, and cached', async () => {
    const body = withPeriods([null, { ...GOOD_PERIOD, temperature: null }, GOOD_PERIOD]);
    route([[path, 200, body]]);
    const service = new NOAAService();
    const warnSpy = vi.spyOn(logger, 'warn');

    expect(await service[method]('SEW', 124, 67)).toBe(body);
    expect(await service[method]('SEW', 124, 67)).toBe(body);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a temperature of 0 is usable', async () => {
    const body = withPeriods([{ ...GOOD_PERIOD, temperature: 0 }]);
    route([[path, 200, body]]);
    expect(await new NOAAService()[method]('SEW', 124, 67)).toBe(body);
  });

  it.each(EMPTY_BODIES)('with the cache off, %s: refused too', async (_title, body) => {
    const config = CacheConfig as { enabled: boolean };
    const before = config.enabled;
    config.enabled = false;
    try {
      route([[path, 200, body]]);
      const error = await caught(new NOAAService()[method]('SEW', 124, 67));
      expect((error as Error).message).toBe(NO_PERIODS_TEXT);
      expect(isNoaaProductFailure(error)).toBe(true);
    } finally {
      config.enabled = before;
    }
  });
});

// ---------------------------------------------------------------------------
// The handler
// ---------------------------------------------------------------------------

describe('get_forecast — NOAA answers with no usable period', () => {
  it('auto, daily: Open-Meteo under the product-failure note', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/forecast?', 200, withPeriods([])]]);
    const fakes = buildFakes();
    const warnSpy = vi.spyOn(logger, 'warn');

    const text = textOf(await callForecast({ ...SEATTLE, days: 2 }, fakes));

    expect(lineUnderHeading(text, '# Weather Forecast (Daily)')).toBe(PRODUCT_NOTE);
    expect(text).toContain('48°F');
    expect(text).not.toContain('does not cover');
    expect(text).not.toContain('0 periods');
    expect(warnsOf(warnSpy, SERVICE_WARN)).toHaveLength(1);
    expect(fakes.metno.getForecast).not.toHaveBeenCalled();
  });

  it('auto, hourly: hourly rows from Open-Meteo under the product-failure note', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/forecast/hourly?', 200, withPeriods({})]]);
    const fakes = buildFakes();

    const text = textOf(await callForecast({ ...SEATTLE, granularity: 'hourly' }, fakes));

    expect(lineUnderHeading(text, '# Weather Forecast (Hourly)')).toBe(PRODUCT_NOTE);
    // The body, not only the heading, is hourly (G323).
    expect(text).toContain('**Temperature:** 41°F');
    expect(text).not.toContain('does not cover');
  });

  it.each(['daily', 'hourly'])('auto, %s, with Open-Meteo down too: MET Norway under its product-failure note', async granularity => {
    route([['/points/', 200, SEATTLE_POINTS], ['/forecast', 200, withPeriods([null])]]);
    const fakes = buildFakes();
    fakes.openMeteo.getForecast.mockRejectedValue(
      new ServiceUnavailableError('OpenMeteo', 'OpenMeteo API is currently unavailable')
    );

    const text = textOf(await callForecast({ ...SEATTLE, days: 5, granularity }, fakes));

    expect(lineUnderHeading(text, '# Weather Forecast (Daily)')).toBe(PRODUCT_METNO_NOTE);
    expect(text).toContain('*Forecast data by MET Norway (CC BY 4.0)*');
    expect(text).not.toContain('does not cover');
  });

  it.each(['daily', 'hourly'])('source "noaa", %s: the error reaches the caller, and nothing else is asked', async granularity => {
    route([['/points/', 200, SEATTLE_POINTS], ['/forecast', 200, null]]);
    const fakes = buildFakes();

    const error = await caught(callForecast({ ...SEATTLE, source: 'noaa', granularity }, fakes));

    expect(formatErrorForUser(error as Error)).toBe(`NOAA API Error: ${NO_PERIODS_TEXT}`);
    expect(fakes.openMeteo.getForecast).not.toHaveBeenCalled();
    expect(fakes.metno.getForecast).not.toHaveBeenCalled();
  });

  it('source "noaa": a life-threatening alert still stands above the failure', async () => {
    const alert = {
      id: 'urn:test:1',
      properties: {
        id: 'urn:test:1',
        event: 'Tornado Warning',
        severity: 'Extreme',
        urgency: 'Immediate',
        certainty: 'Observed',
        status: 'Actual',
        messageType: 'Alert',
        headline: 'Tornado Warning issued',
        areaDesc: 'King, WA',
        effective: '2026-12-02T07:55:00Z',
        expires: '2026-12-02T08:45:00Z',
      },
    };
    route([
      ['/points/', 200, SEATTLE_POINTS],
      ['/alerts', 200, { type: 'FeatureCollection', features: [alert] }],
      ['/forecast', 200, withPeriods([])],
    ]);
    const fakes = buildFakes();
    const error = await caught(handleGetForecast(
      { ...SEATTLE, source: 'noaa' },
      fakes.noaa,
      fakes.openMeteo as unknown as OpenMeteoService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService,
      undefined,
      undefined,
      true
    ));

    expect((error as Error).message).toBe(NO_PERIODS_TEXT);
    expect(criticalAlertBannerFromError(error)).toContain('Tornado Warning');
  });

  describe('include_astronomy with a time that cannot be read', () => {
    const LINE = '*Some moon and twilight lines can be missing, because a date or time in this forecast cannot be read.*\n\n';
    const MOON_DATES = '**Next full moon:**';
    const NEXT_DAY = { ...GOOD_PERIOD, name: 'Thursday', startTime: '2026-12-03T06:00:00-08:00', endTime: '2026-12-03T18:00:00-08:00' };
    const ALERT = {
      id: 'urn:test:1',
      properties: {
        id: 'urn:test:1', event: 'Tornado Warning', severity: 'Extreme', urgency: 'Immediate', certainty: 'Observed',
        status: 'Actual', messageType: 'Alert', headline: 'Tornado Warning issued', areaDesc: 'King, WA',
        effective: '2026-12-02T07:55:00Z', expires: '2026-12-02T08:45:00Z',
      },
    };
    const astronomy = async (periods: unknown[], args: Record<string, unknown> = {}, fakes = buildFakes()): Promise<string> => {
      route([
        ['/points/', 200, SEATTLE_POINTS],
        ['/alerts', 200, { type: 'FeatureCollection', features: [ALERT] }],
        ['/forecast', 200, withPeriods(periods)],
      ]);
      return textOf(await handleGetForecast(
        { ...SEATTLE, source: 'noaa', days: 2, include_astronomy: true, ...args },
        fakes.noaa,
        fakes.openMeteo as unknown as OpenMeteoService,
        {} as unknown as LocationStore,
        {} as unknown as GeocodingService,
        undefined, undefined, true
      ));
    };

    it.each(['soon', 5, {}, 'Wed, 02 Dec 2026 06:00:00 -0800'])('NOAA, the first start time is %j: banner, forecast, one line', async startTime => {
      const text = await astronomy([{ ...GOOD_PERIOD, startTime }, NEXT_DAY]);
      expect(text).toContain('Tornado Warning');
      expect(text).toContain('## Today\n**Temperature:** 45°F');
      expect(text.split('**Twilight:**')).toHaveLength(2);
      expect(text.split(LINE)).toHaveLength(2);
      expect(text).not.toContain(MOON_DATES);
    });

    it('NOAA, a later start time: the next moon dates stay, with the line', async () => {
      const text = await astronomy([GOOD_PERIOD, { ...NEXT_DAY, startTime: 'soon' }]);
      expect(text).toContain(MOON_DATES);
      expect(text.split(LINE)).toHaveLength(2);
    });

    it('Open-Meteo, a date in the list: banner, forecast, one line', async () => {
      const fakes = buildFakes();
      const body = buildOpenMeteoForecastResponse();
      if (body.daily) body.daily.time = ['soon', '2026-12-03'];
      fakes.openMeteo.getForecast.mockResolvedValue(body);
      const text = await astronomy([], { source: 'openmeteo' }, fakes);
      expect(text).toContain('Tornado Warning');
      expect(text).toContain('48°F');
      expect(text.split('**Twilight:**')).toHaveLength(2);
      expect(text.split(LINE)).toHaveLength(2);
      expect(text).not.toContain(MOON_DATES);
    });

    // A date that is no string, one that the calendar does not have, and a time with no date.
    const NO_DATES: unknown[] = [{ toString: null }, '2026-02-30', '12:30'];

    it.each([...NO_DATES, '2026-02-30T06:00:00-08:00'])('NOAA, no name and the start time %j: no date is made up', async startTime => {
      const text = await astronomy([{ ...GOOD_PERIOD, name: '', startTime }, NEXT_DAY], { include_normals: true });
      expect(text).toContain('Tornado Warning');
      expect(text).toContain('## Time not given\n**Temperature:** 45°F');
      expect(text).toContain('## Thursday\n');
      expect(text.split('**Twilight:**')).toHaveLength(2);
      expect(text.split(LINE)).toHaveLength(2);
      expect(text).not.toContain(MOON_DATES);
      expect(text).not.toContain('Climate Context');
    });

    it.each(NO_DATES)('Open-Meteo, the first date is %j: its values stay, and no date is made up', async date => {
      const fakes = buildFakes();
      const body = buildOpenMeteoForecastResponse();
      if (body.daily) body.daily.time = [date as string, '2026-12-03'];
      fakes.openMeteo.getForecast.mockResolvedValue(body);
      const text = await astronomy([], { source: 'openmeteo', include_normals: true }, fakes);
      expect(text).toContain('Tornado Warning');
      expect(text).toContain('## Date not given\n**Temperature:** High 48°F / Low 39°F\n');
      expect(text).toContain('## Thursday, December 3\n');
      expect(text.split('**Twilight:**')).toHaveLength(2);
      expect(text.split(LINE)).toHaveLength(2);
      expect(text).not.toContain(MOON_DATES);
      expect(text).not.toContain('Climate Context');
    });

    it.each(['noaa', 'openmeteo'])('control, %s: readable times give every line and no notice', async source => {
      const text = await astronomy([GOOD_PERIOD, NEXT_DAY], { source });
      expect(text.split('**Twilight:**')).toHaveLength(3);
      expect(text).toContain(MOON_DATES);
      expect(text).not.toContain('can be missing');
    });

    it('control: no notice without include_astronomy, or for hourly', async () => {
      expect(await astronomy([{ ...GOOD_PERIOD, startTime: 'soon' }], { include_astronomy: false })).not.toContain('can be missing');
      expect(await astronomy([{ ...GOOD_PERIOD, startTime: 'soon' }], { granularity: 'hourly' })).not.toContain('can be missing');
    });
  });

  describe('no forecast at all: nothing the empty page carried vanishes without a word', () => {
    const SPC_LINE = '⛈️ **SPC convective outlook:** Enhanced Risk (level 3 of 5), today';
    const END = ' That is not an all-clear. Call get_alerts for official warnings, and see https://www.weather.gov for the NWS forecast.*\n\n';
    const SNOW_ONLY = `*There is no NOAA forecast to show, so any NWS snow and ice amounts are not shown either.${END}`;

    const failed = async (
      args: Record<string, unknown>, status: number, spcLines = '', fakes = buildFakes(), cpc?: CpcOutlookService
    ): Promise<string> => {
      vi.mocked(resolveSpcOutlookLines).mockResolvedValueOnce(spcLines);
      const id = (type: string): string => `0a0a0a0a-1111-4222-8333-${type === 'AFD' ? '1' : '2'}44444444444`;
      const product = (type: string): Record<string, unknown> => ({
        '@graph': [{ id: id(type), issuanceTime: '2026-12-02T07:00:00+00:00', productCode: type }],
      });
      const text = (type: string, body: string): Record<string, unknown> => ({
        id: id(type), issuanceTime: '2026-12-02T07:00:00+00:00', productCode: type, productText: body,
      });
      route([
        ['/points/', 200, { properties: { ...SEATTLE_POINTS.properties, cwa: 'SEW' } }],
        ['types/AFD', 200, product('AFD')],
        ['types/HWO', 200, product('HWO')],
        [`/products/${id('AFD')}`, 200, text('AFD', 'AFD-SENTINEL')],
        [`/products/${id('HWO')}`, 200, text('HWO', 'HWO-SENTINEL damaging winds are likely')],
        ['/forecast', status, withPeriods([])],
      ]);
      const error = await caught(handleGetForecast(
        { ...SEATTLE, source: 'noaa', ...args },
        fakes.noaa,
        fakes.openMeteo as unknown as OpenMeteoService,
        {} as unknown as LocationStore,
        {} as unknown as GeocodingService,
        undefined, undefined, undefined, fakes.metno as unknown as MetnoService,
        {} as unknown as SpcService,
        undefined, undefined, undefined,
        cpc
      ));
      return criticalAlertBannerFromError(error);
    };
    const allDown = (): Fakes => {
      const fakes = buildFakes();
      fakes.openMeteo.getForecast.mockRejectedValue(
        new ServiceUnavailableError('OpenMeteo', 'OpenMeteo API is currently unavailable')
      );
      fakes.metno.getForecast.mockRejectedValue(new Error('MET Norway forecast is not available'));
      return fakes;
    };

    it.each(['daily', 'hourly'])('%s: the snow and ice amounts are named, with nothing else asked for', async granularity => {
      expect(await failed({ granularity }, 200)).toBe(SNOW_ONLY);
    });

    it('include_severe_weather: the SPC line stays, and the chances are named too', async () => {
      expect(await failed({ include_severe_weather: true }, 200, `${SPC_LINE}\n`)).toBe(
        `${SPC_LINE}\n\n*There is no NOAA forecast to show, so any NWS snow and ice amounts and severe weather chances are not shown either.${END}`
      );
    });

    it.each(['noaa', 'auto'])('source "%s", include_discussion: the outlook and the discussion stay, the error last', async source => {
      const text = await failed({ source, include_discussion: true }, 200, `${SPC_LINE}\n`, allDown());
      expect(text.startsWith(`${SPC_LINE}\n\n${SNOW_ONLY}`)).toBe(true);
      expect(text).toContain('### Hazardous Weather Outlook');
      expect(text).toContain('HWO-SENTINEL damaging winds are likely');
      expect(text).toContain('AFD-SENTINEL');
      // The error text follows on a line of its own, outside the raw-text fence.
      expect(text.endsWith('\n```\n\n')).toBe(true);
    });

    it('the CPC outlook and the solar section are named when the page had them', async () => {
      vi.mocked(resolveCpcOutlookSection).mockResolvedValueOnce('\n## CPC\n');
      expect(await failed({ include_solar: true, include_severe_weather: true }, 200, '', buildFakes(), {} as unknown as CpcOutlookService)).toBe(
        `*There is no NOAA forecast to show, so any NWS snow and ice amounts, severe weather chances and the CPC 6-10 and 8-14 day outlook are not shown either. The solar section, which comes from Open-Meteo, is not shown either.${END}`
      );
    });

    it('the solar section alone is not called an NWS one', async () => {
      expect(await failed({ include_solar: true }, 200)).toBe(
        `*There is no NOAA forecast to show, so any NWS snow and ice amounts are not shown either. The solar section, which comes from Open-Meteo, is not shown either.${END}`
      );
    });

    it('a CPC outlook that had nothing to show is not named', async () => {
      expect(await failed({}, 200, '', buildFakes(), {} as unknown as CpcOutlookService)).toBe(SNOW_ONLY);
    });

    it('get_weather_summary: the line stands in the unavailable section', async () => {
      route([['/points/', 200, SEATTLE_POINTS], ['/forecast?', 200, withPeriods([])]]);
      const text = textOf(await callSummary({ ...SEATTLE, source: 'noaa' }, buildFakes()));
      expect(text).toContain(`## forecast (unavailable)\n\n${SNOW_ONLY}⚠️ Could not retrieve forecast data for this location: ${NO_PERIODS_TEXT}\n`);
    });

    it('control: a 404 carries what it did before, nothing', async () => {
      expect(await failed({ include_severe_weather: true, include_discussion: true }, 404, `${SPC_LINE}\n`)).toBe('');
    });
  });

  describe('the entries of the requested range hold nothing readable', () => {
    const LATER = { ...GOOD_PERIOD, name: 'Friday' };

    it.each<[string, unknown[]]>([
      ['empty objects', [{}, {}, {}, {}]],
      ['a temperature with no unit', [{ temperature: 50 }, {}, {}, {}]],
      ['headings only', [{ name: 'Today' }, { name: 'Tonight' }, { startTime: GOOD_PERIOD.startTime }, {}]],
    ])('%s, with a good period after them: a failed forecast', async (_title, blank) => {
      route([['/points/', 200, SEATTLE_POINTS], ['/forecast', 200, withPeriods([...blank, LATER])]]);
      expect((await caught(callForecast({ ...SEATTLE, source: 'noaa', days: 2 }, buildFakes())) as Error).message).toBe(NO_PERIODS_TEXT);

      const text = textOf(await callForecast({ ...SEATTLE, days: 2 }, buildFakes()));
      expect(lineUnderHeading(text, '# Weather Forecast (Daily)')).toBe(PRODUCT_NOTE);
    });

    describe('the periods hold only a value that this call does not print', () => {
      // The service asks for a number as temperature; without its unit it is not printed.
      const HEADED = { name: 'Today', temperature: 45, startTime: GOOD_PERIOD.startTime, endTime: GOOD_PERIOD.endTime, isDaytime: true };
      const PROSE = { ...HEADED, detailedForecast: 'Sunny throughout.' };
      const CHANCE = { ...HEADED, probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 70 } };
      const NO_CHANCE = { include_precipitation_probability: false };

      it.each<[string, unknown, Record<string, unknown>]>([
        ['hourly, only the long text', PROSE, { granularity: 'hourly' }],
        ['hourly, only the long text, detail "full"', PROSE, { granularity: 'hourly', detail: 'full' }],
        ['hourly, only a rain chance that is off', CHANCE, { granularity: 'hourly', ...NO_CHANCE }],
        ['daily, only a rain chance that is off', CHANCE, NO_CHANCE],
        ['daily at "summary", only the long text', PROSE, { detail: 'summary' }],
      ])('%s: a failed forecast', async (_title, period, args) => {
        route([['/points/', 200, SEATTLE_POINTS], ['/forecast', 200, withPeriods([period, period])]]);
        expect((await caught(callForecast({ ...SEATTLE, source: 'noaa', ...args }, buildFakes())) as Error).message).toBe(NO_PERIODS_TEXT);

        const text = textOf(await callForecast({ ...SEATTLE, days: 2, ...args }, buildFakes()));
        expect(text).toContain(PRODUCT_NOTE);
      });

      it.each<[string, unknown, Record<string, unknown>, string]>([
        ['daily, the long text', PROSE, {}, 'Sunny throughout.'],
        ['daily, a rain chance', CHANCE, {}, '**Precipitation Chance:** 70%'],
        ['hourly, a rain chance', CHANCE, { granularity: 'hourly' }, '**Precipitation Chance:** 70%'],
      ])('control, %s: printed, so a NOAA forecast', async (_title, period, args, printed) => {
        route([['/points/', 200, SEATTLE_POINTS], ['/forecast', 200, withPeriods([period])]]);
        expect(textOf(await callForecast({ ...SEATTLE, source: 'noaa', ...args }, buildFakes()))).toContain(printed);
      });

      it.each([
        ['daily', 5, true],
        ['daily', 0, false],
        ['hourly', 5, false],
      ])('%s, %d mm of rain in the gridpoint: a forecast is %s', async (granularity, value, shown) => {
        const rain = { uom: 'wmoUnit:mm', values: [{ validTime: '2026-12-02T14:00:00+00:00/PT12H', value }] };
        route([
          ['/points/', 200, SEATTLE_POINTS],
          ['/forecast', 200, withPeriods([PROSE])],
          ['/gridpoints/', 200, { properties: { quantitativePrecipitation: rain } }],
        ]);
        const fakes = buildFakes();
        const answer = handleGetForecast(
          { ...SEATTLE, source: 'noaa', detail: 'summary', granularity },
          fakes.noaa, fakes.openMeteo as unknown as OpenMeteoService,
          {} as unknown as LocationStore, {} as unknown as GeocodingService,
          undefined, undefined, undefined, undefined, undefined, undefined, undefined, true
        );
        if (shown) {
          expect(textOf(await answer)).toContain('## Today\n**Precipitation:** 0.20 in\n');
        } else {
          expect((await caught(answer) as Error).message).toBe(NO_PERIODS_TEXT);
        }
      });
    });

    describe('the gridpoint is read only for an answer that can print its rain', () => {
      const PROSE = { ...GOOD_PERIOD, temperatureUnit: undefined, windSpeed: undefined, shortForecast: undefined };
      const RAIN = { properties: { quantitativePrecipitation: {
        uom: 'wmoUnit:mm', values: [{ validTime: '2026-12-02T14:00:00+00:00/PT12H', value: 5 }],
      } } };
      const gridReads = (): number => mockGet.mock.calls.filter(([url]) => String(url).endsWith('/gridpoints/SEW/124,67')).length;
      /** The first gridpoint read gives rain, and each later one fails. */
      const routeOnce = (periods: unknown[]): void => {
        mockGet.mockImplementation((url: string) => {
          if (url.includes('/points/')) return Promise.resolve({ data: SEATTLE_POINTS });
          if (url.includes('/forecast')) return Promise.resolve({ data: withPeriods(periods) });
          return gridReads() > 1 ? Promise.reject(httpError(404)) : Promise.resolve({ data: RAIN });
        });
      };
      const withAmounts = (args: Record<string, unknown>, fakes = buildFakes()): ReturnType<typeof handleGetForecast> => handleGetForecast(
        { ...SEATTLE, ...args },
        fakes.noaa, fakes.openMeteo as unknown as OpenMeteoService,
        {} as unknown as LocationStore, {} as unknown as GeocodingService,
        undefined, undefined, undefined, undefined, undefined, true, undefined, true
      );

      it('cache off, and every later read fails: the rain that made it a forecast is printed', async () => {
        vi.spyOn(CacheConfig, 'enabled', 'get').mockReturnValue(false);
        routeOnce([PROSE]);
        const text = textOf(await withAmounts({ source: 'noaa', detail: 'summary' }));
        expect(text).toContain('## Today\n**Precipitation:** 0.20 in\n');
      });

      it.each<[string, unknown, Record<string, unknown>]>([
        // The service keeps this one, for a call that prints the chance.
        ['hourly', { ...PROSE, probabilityOfPrecipitation: { value: 70 } }, { granularity: 'hourly', include_precipitation_probability: false }],
        ['daily, no start time', { ...PROSE, startTime: 'soon' }, { detail: 'summary' }],
        ['daily, no end time', { ...PROSE, endTime: undefined }, { detail: 'summary' }],
      ])('%s: refused with no gridpoint read', async (_title, period, args) => {
        routeOnce([period]);
        expect(textOf(await withAmounts(args))).toContain(PRODUCT_NOTE);
        expect(gridReads()).toBe(0);
      });

      it('get_weather_summary, which prints no amounts: refused with no gridpoint read', async () => {
        routeOnce([PROSE]);
        const fakes = buildFakes();
        const text = textOf(await handleGetWeatherSummary(
          { ...SEATTLE, include: ['forecast'] },
          fakes.noaa, fakes.openMeteo as unknown as OpenMeteoService,
          { isAvailable: () => false } as unknown as NCEIService,
          {} as unknown as LocationStore, {} as unknown as GeocodingService
        ));
        expect(text).toContain(PRODUCT_NOTE);
        expect(gridReads()).toBe(0);
      });
    });

    it('hourly, only the long text: not kept, so the next call shows the repaired forecast', async () => {
      const fakes = buildFakes();
      const args = { ...SEATTLE, source: 'noaa', granularity: 'hourly' };
      route([['/points/', 200, SEATTLE_POINTS], ['/forecast', 200, withPeriods([{ ...GOOD_PERIOD, temperatureUnit: undefined, windSpeed: undefined, shortForecast: undefined }])]]);
      expect((await caught(callForecast(args, fakes)) as Error).message).toBe(NO_PERIODS_TEXT);
      route([['/points/', 200, SEATTLE_POINTS], ['/forecast', 200, withPeriods([GOOD_PERIOD])]]);
      expect(textOf(await callForecast(args, fakes))).toContain('**Temperature:** 45°F');
    });

    it('a range that reaches the good period is a NOAA forecast', async () => {
      route([['/points/', 200, SEATTLE_POINTS], ['/forecast', 200, withPeriods([{}, {}, {}, {}, LATER])]]);
      expect(textOf(await callForecast({ ...SEATTLE, source: 'noaa', days: 3 }, buildFakes()))).toContain('## Friday\n');
    });
  });

  it('get_weather_summary: the forecast section is there with the note', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/forecast?', 200, withPeriods([])]]);

    const text = textOf(await callSummary({ ...SEATTLE }, buildFakes()));

    expect(lineUnderHeading(text, '# Weather Forecast (Daily)')).toBe(PRODUCT_NOTE);
    expect(text).not.toContain('forecast (unavailable)');
  });

  it('control: a 503 still propagates, and Open-Meteo is not asked', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/forecast', 503, undefined]]);
    const fakes = buildFakes();

    expect(await caught(callForecast({ ...SEATTLE }, fakes))).toBeInstanceOf(ServiceUnavailableError);
    expect(fakes.openMeteo.getForecast).not.toHaveBeenCalled();
  });

  it('control: Toronto keeps the coverage note', async () => {
    route([['/points/', 404, undefined]]);

    const text = textOf(await callForecast({ ...TORONTO, days: 2 }, buildFakes()));

    expect(lineUnderHeading(text, '# Weather Forecast')).toBe(COVERAGE_NOTE);
  });
});

// ---------------------------------------------------------------------------
// The MET Norway handoff
// ---------------------------------------------------------------------------

describe('get_forecast — an empty NOAA answer does not commit the handoff race', () => {
  it('NOAA is empty at 10 s and Open-Meteo hangs: MET Norway starts at the handoff point and serves', async () => {
    const budget = 55_000;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: FIXED_NOW });
    const base = Date.now();
    const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
    mockGet.mockImplementation(async (url: string) => {
      if (url.includes('/points/')) return { data: SEATTLE_POINTS };
      if (url.includes('/forecast?')) {
        await sleep(10_000);
        return { data: withPeriods([]) };
      }
      throw new Error(`unrouted ${url}`);
    });
    const fakes = buildFakes();
    fakes.openMeteo.getForecast.mockImplementation(async () => {
      await sleep(remainingToolBudgetMs() ?? 0);
      throw new ServiceUnavailableError('OpenMeteo', 'OpenMeteo API is currently unavailable');
    });
    let metnoStartedWith: number | undefined;
    fakes.metno.getForecast.mockImplementation(async () => {
      metnoStartedWith = remainingToolBudgetMs();
      await sleep(600);
      return buildMetnoAggregate();
    });

    let servedAt = -1;
    const settled = runWithToolBudget(budget, () => callForecast({ ...SEATTLE }, fakes), { now: () => Date.now() - base })
      .then(result => {
        servedAt = Date.now() - base;
        return textOf(result);
      });
    settled.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(60_000);
    const text = await settled;

    expect(metnoStartedWith).toBe(METNO_BUDGET_RESERVE_MS);
    expect(servedAt).toBe(budget - METNO_BUDGET_RESERVE_MS + 600);
    expect(lineUnderHeading(text, '# Weather Forecast')).toBe(PRODUCT_METNO_NOTE);
  });
});
