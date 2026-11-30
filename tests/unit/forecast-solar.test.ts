/**
 * `get_forecast` `include_solar` (T3 of .devdocs/plan-solar-forecast-impl.md).
 *
 * Driven through `handleGetForecast` with plain fakes (G70). The SPC and discussion
 * resolvers are module-mocked so the placement row can make both yield text. Assertions
 * read the `## Solar` block, not the whole report (G96).
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';

const spcMock = vi.hoisted(() => ({ lines: '' }));
const discussionMock = vi.hoisted(() => ({ text: '' }));

vi.mock('../../src/handlers/spcOutlookLine.js', () => ({
  resolveSpcOutlookLines: vi.fn(() => Promise.resolve(spcMock.lines)),
}));
vi.mock('../../src/handlers/forecastDiscussion.js', () => ({
  resolveForecastDiscussion: vi.fn(() => Promise.resolve(discussionMock.text)),
}));

import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { SOLAR_FAILURE_NOTE } from '../../src/handlers/solarSection.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MetnoService } from '../../src/services/metno.js';
import type { SpcService } from '../../src/services/spc.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type { MetnoDailyAggregate, MetnoDailyForecast } from '../../src/utils/metnoParse.js';
import { DataNotFoundError, ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';

const TOKYO = { latitude: 35.6762, longitude: 139.6503 };
const GRAND_RAPIDS = { latitude: 42.9634, longitude: -85.6681 };
const NOAA_FOOTER = '*Data source: NOAA National Weather Service (US)*';

const SOLAR_DAILY: OpenMeteoForecastResponse = {
  latitude: 35.68,
  longitude: 139.65,
  generationtime_ms: 0.1,
  utc_offset_seconds: 32400,
  timezone: 'Asia/Tokyo',
  timezone_abbreviation: 'JST',
  elevation: 40,
  daily: {
    time: ['2026-09-11', '2026-09-12'],
    shortwave_radiation_sum: [11.4, 20.3],
    sunshine_duration: [20880, 36000],
    daylight_duration: [36360, 44640],
  },
  daily_units: { time: 'iso8601', shortwave_radiation_sum: 'MJ/m²' },
} as OpenMeteoForecastResponse;

/** The section this fixture renders, read from the formatter's own output (G36). */
const SOLAR_DAY_1 = '- **Fri Sep 11:** 3.2 kWh/m² (3.2 peak sun hours) · sunshine 5.8 of 10.1 h';

function forecastResponse(): OpenMeteoForecastResponse {
  return {
    latitude: 35.68,
    longitude: 139.65,
    generationtime_ms: 0.1,
    utc_offset_seconds: 32400,
    timezone: 'Asia/Tokyo',
    timezone_abbreviation: 'JST',
    elevation: 40,
    daily: {
      time: ['2026-09-11', '2026-09-12'],
      temperature_2m_max: [82, 80],
      temperature_2m_min: [70, 68],
    },
  };
}

function hourlyResponse(): OpenMeteoForecastResponse {
  return {
    ...forecastResponse(),
    daily: undefined,
    hourly: {
      time: ['2026-09-11T00:00', '2026-09-11T01:00'],
      temperature_2m: [70, 69],
    },
  } as unknown as OpenMeteoForecastResponse;
}

function omFake(solar: () => Promise<OpenMeteoForecastResponse> = () => Promise.resolve(SOLAR_DAILY), main = forecastResponse()) {
  return {
    getForecast: vi.fn().mockResolvedValue(main),
    getSolarDaily: vi.fn(solar),
    getWeatherDescription: vi.fn((code: number) => `WX-${code}`),
  };
}

function noaaFake() {
  return {
    getPointData: vi.fn().mockResolvedValue({ properties: { gridId: 'GRR', gridX: 1, gridY: 1, timeZone: 'America/Detroit' } }),
    getForecast: vi.fn().mockResolvedValue({
      properties: {
        units: 'us',
        generatedAt: '2026-09-11T00:00:00-04:00',
        updateTime: '2026-09-11T00:00:00-04:00',
        elevation: { unitCode: 'wmoUnit:m', value: 10 },
        periods: [
          {
            number: 1,
            name: 'Today',
            startTime: '2026-09-11T06:00:00-04:00',
            endTime: '2026-09-11T18:00:00-04:00',
            isDaytime: true,
            temperature: 75,
            temperatureUnit: 'F',
            temperatureTrend: null,
            probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
            windSpeed: '5 mph',
            windDirection: 'N',
            icon: '',
            shortForecast: 'Sunny',
            detailedForecast: 'Sunny throughout.',
          },
        ],
      },
    }),
    getHourlyForecast: vi.fn(),
    getGridpointData: vi.fn().mockRejectedValue(new Error('not needed')),
    getGridpointDataByCoordinates: vi.fn().mockRejectedValue(new Error('not needed')),
    getAlerts: vi.fn().mockResolvedValue({ features: [] }),
  };
}

function metnoDay(i: number): MetnoDailyForecast {
  const date = `2026-09-${String(11 + i).padStart(2, '0')}`;
  return {
    date,
    startsAt: `${date}T00:00:00.000+09:00`,
    hoursCovered: 24,
    complete: true,
    temperatureMaxC: 17,
    temperatureMinC: 10,
    temperatureBasis: 'window',
    precipitationMm: 0,
    precipitationProbabilityMaxPct: 10,
    windSpeedMaxMps: 4,
    windFromDirectionDeg: 180,
    symbolCode: 'partlycloudy_day',
  } as MetnoDailyForecast;
}

function metnoFake() {
  const days = [metnoDay(0), metnoDay(1)];
  const aggregate = {
    timezone: 'Asia/Tokyo',
    elevationM: 20,
    days,
    completeDayCount: 2,
    entriesSeen: 8,
    entriesAggregated: 8,
    entriesTrimmed: false,
  } as MetnoDailyAggregate;
  return { getForecast: vi.fn().mockResolvedValue(aggregate) };
}

interface Run {
  args: Record<string, unknown>;
  om?: ReturnType<typeof omFake>;
  noaa?: ReturnType<typeof noaaFake>;
  metno?: ReturnType<typeof metnoFake>;
  spc?: boolean;
}

async function run({ args, om = omFake(), noaa = noaaFake(), metno, spc }: Run) {
  const result = await handleGetForecast(
    { days: 2, ...args },
    noaa as unknown as NOAAService,
    om as unknown as OpenMeteoService,
    {} as LocationStore,
    {} as GeocodingService,
    { isAvailable: () => false } as unknown as NCEIService,
    undefined,
    undefined,
    metno as unknown as MetnoService | undefined,
    spc ? ({} as SpcService) : undefined
  );
  return { result, text: result.content.map((c) => c.text).join('\n'), om, noaa };
}

function solarBlock(text: string): string {
  const start = text.indexOf('\n## Solar\n');
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = text.slice(start + 1);
  const next = rest.indexOf('\n## ', 1);
  return next === -1 ? rest : rest.slice(0, next);
}

let warn: MockInstance<typeof logger.warn>;

beforeEach(() => {
  spcMock.lines = '';
  discussionMock.text = '';
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('include_solar on get_forecast', () => {
  it('Open-Meteo path renders the section, and metric equals imperial', async () => {
    const imperial = await run({ args: { ...TOKYO, include_solar: true } });
    const metric = await run({ args: { ...TOKYO, include_solar: true, units: 'metric' } });
    const block = solarBlock(imperial.text);
    expect(block.split('\n')).toContain(SOLAR_DAY_1);
    expect(block).toContain('not panel output');
    expect(solarBlock(metric.text)).toBe(block);
    expect(imperial.om.getSolarDaily).toHaveBeenCalledWith(TOKYO.latitude, TOKYO.longitude, 2);
  });

  it('NOAA path renders the section below the NOAA footer', async () => {
    const { text, om } = await run({ args: { ...GRAND_RAPIDS, include_solar: true } });
    expect(text.indexOf('\n## Solar\n')).toBeGreaterThan(text.indexOf(NOAA_FOOTER));
    expect(om.getSolarDaily).toHaveBeenCalledTimes(1);
    expect(om.getSolarDaily).toHaveBeenCalledWith(GRAND_RAPIDS.latitude, GRAND_RAPIDS.longitude, 2);
  });

  it('NOAA -> Open-Meteo fallback renders the section once', async () => {
    const noaa = noaaFake();
    noaa.getForecast.mockRejectedValue(new DataNotFoundError('NOAA', 'no forecast here'));
    const { text } = await run({ args: { ...GRAND_RAPIDS, include_solar: true }, noaa });
    expect(text.split('\n## Solar\n')).toHaveLength(2);
  });

  it('Open-Meteo -> met.no fallback renders the met.no forecast plus the failure note', async () => {
    const om = omFake(() => Promise.reject(new ServiceUnavailableError('OpenMeteo', 'OpenMeteo API is currently unavailable')));
    om.getForecast.mockRejectedValue(new ServiceUnavailableError('OpenMeteo', 'OpenMeteo API is currently unavailable'));
    const metno = metnoFake();
    const { text } = await run({ args: { ...TOKYO, include_solar: true }, om, metno });
    expect(metno.getForecast).toHaveBeenCalled();
    expect(text.endsWith(SOLAR_FAILURE_NOTE) || text.includes(SOLAR_FAILURE_NOTE)).toBe(true);
  });

  it('hourly renders the section after the hourly entries', async () => {
    const om = omFake(undefined, hourlyResponse());
    const { text } = await run({ args: { ...TOKYO, include_solar: true, granularity: 'hourly' }, om });
    expect(text.indexOf('\n## Solar\n')).toBeGreaterThan(text.lastIndexOf('**Temperature:**'));
    expect(text.lastIndexOf('**Temperature:**')).toBeGreaterThan(-1);
    expect(solarBlock(text).split('\n')).toContain(SOLAR_DAY_1);
  });

  it('places the section after the SPC line and before the discussion', async () => {
    spcMock.lines = 'SPC-LINE-MARKER\n';
    discussionMock.text = '\n## Area Forecast Discussion\n\nDISCUSSION-MARKER\n';
    const { text } = await run({ args: { ...GRAND_RAPIDS, include_solar: true, include_discussion: true }, spc: true });
    const footer = text.indexOf(NOAA_FOOTER);
    const spc = text.indexOf('SPC-LINE-MARKER');
    const solar = text.indexOf('\n## Solar\n');
    const discussion = text.indexOf('DISCUSSION-MARKER');
    expect(footer).toBeGreaterThan(-1);
    expect(spc).toBeGreaterThan(footer);
    expect(solar).toBeGreaterThan(spc);
    expect(discussion).toBeGreaterThan(solar);
  });

  it.each([
    [{ granularity: 'minutely' }, 'include_solar gives daily totals and cannot be combined with granularity "minutely"; use "daily" or "hourly"'],
    [{ compare_models: true }, 'include_solar cannot be combined with compare_models; request the solar section with the standard forecast'],
    [{ ensemble_spread: true }, 'include_solar cannot be combined with ensemble_spread; request the solar section with the standard forecast'],
    [{ compare_models: true, granularity: 'hourly' }, 'compare_models requires daily granularity'],
  ])('%o with include_solar is a validation error before any request', async (extra, message) => {
    const om = omFake();
    const noaa = noaaFake();
    await expect(run({ args: { ...TOKYO, include_solar: true, ...extra }, om, noaa })).rejects.toThrow(message);
    expect(om.getSolarDaily).not.toHaveBeenCalled();
    expect(om.getForecast).not.toHaveBeenCalled();
    expect(noaa.getPointData).not.toHaveBeenCalled();
  });

  it('a failed solar request renders the forecast plus the failure note, warns once, and is not isError', async () => {
    const om = omFake(() => Promise.reject(new ServiceUnavailableError('OpenMeteo', 'OpenMeteo API is currently unavailable')));
    const { text, result } = await run({ args: { ...TOKYO, include_solar: true }, om });
    expect(text).toContain('# Weather Forecast');
    expect(text.endsWith(SOLAR_FAILURE_NOTE)).toBe(true);
    expect((result as { isError?: boolean }).isError).toBeUndefined();
    const solarWarns = warn.mock.calls.filter((c) => c[0] === 'Solar radiation unavailable; note rendered');
    expect(solarWarns).toHaveLength(1);
    expect(solarWarns[0][1]).toEqual({ service: 'OpenMeteo', errorClass: 'ServiceUnavailableError' });
  });

  it('a failure the service already logged is not warned again by the handler', async () => {
    const error = new ServiceUnavailableError('OpenMeteo', 'OpenMeteo API is currently unavailable');
    markLogged(error);
    const om = omFake(() => Promise.reject(error));
    await run({ args: { ...TOKYO, include_solar: true }, om });
    expect(warn.mock.calls.filter((c) => c[0] === 'Solar radiation unavailable; note rendered')).toHaveLength(0);
  });

  it('absent and false render identical text and make no solar request', async () => {
    const absent = await run({ args: { ...TOKYO } });
    const off = await run({ args: { ...TOKYO, include_solar: false } });
    expect(off.text).toBe(absent.text);
    expect(absent.om.getSolarDaily).not.toHaveBeenCalled();
    expect(off.om.getSolarDaily).not.toHaveBeenCalled();
    expect(absent.text).not.toContain('\n## Solar\n');
  });

  it('get_weather_summary never forwards include_solar (G19)', async () => {
    const om = omFake();
    const noaa = noaaFake();
    const result = await handleGetWeatherSummary(
      { ...TOKYO, include_solar: true, include: ['forecast'] },
      noaa as unknown as NOAAService,
      om as unknown as OpenMeteoService,
      { isAvailable: () => false } as unknown as NCEIService,
      {} as LocationStore,
      {} as GeocodingService
    );
    const text = result.content.map((c) => c.text).join('\n');
    expect(text).toContain('# Weather Summary');
    expect(om.getSolarDaily).not.toHaveBeenCalled();
    expect(text).not.toContain('\n## Solar\n');
  });
});
