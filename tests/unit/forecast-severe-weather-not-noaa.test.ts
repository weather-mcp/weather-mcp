/**
 * include_severe_weather on a forecast that is not NOAA's: one line says that no chances are
 * shown and that this is no all-clear. Each path runs three times, with the option left out,
 * sent as false and sent as true, so the line is checked against the whole answer.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { parseSpcCategoricalOutlook } from '../../src/utils/spcOutlook.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { DataNotFoundError, ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const TOKYO = { latitude: 35.6762, longitude: 139.6503 };
const REGINA = { latitude: 50.4452, longitude: -104.6189 };
/** Inside the CONUS routing box, so `auto` asks NOAA first. */
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };
const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
/** Inside a Marginal Risk area of the 2026-04-28 outlook. */
const ST_LOUIS = { latitude: 38.3, longitude: -90.0 };

const LINE =
  '*Severe weather chances (`include_severe_weather`) come only with the official forecast of the National Weather Service (NWS), and this answer does not use it, so none are shown. That is not an all-clear. Call get_alerts for official warnings.*';

type Fn = (...args: unknown[]) => unknown;
interface Services {
  noaa?: Record<string, Fn>;
  openMeteo?: Record<string, Fn>;
  metno?: Record<string, Fn>;
  spc?: Record<string, Fn>;
}
interface Path {
  name: string;
  now: string;
  args: Record<string, unknown>;
  services: () => Services;
  /** Text that only this path prints, so a row cannot pass on another path. */
  marker: string;
  /** Runs inside a tool budget, on a fake timer. */
  handoff?: true;
}

const resolves = (value: unknown): Fn => async () => value;
const rejects = (error: Error): Fn => async () => { throw error; };
const hangs: Fn = () => new Promise(() => undefined);
const outage = (): Error => new ServiceUnavailableError('OpenMeteo', 'OpenMeteo API is currently unavailable');
const refusal = (): Error => new DataNotFoundError('NOAA', 'Unable to provide data for requested point');

const describeCode: Record<string, Fn> = { getWeatherDescription: (code) => `WX-${String(code)}` };

const dailyBody = (timezone: string, dates: string[]) => ({
  elevation: 76,
  timezone,
  daily: { time: dates, temperature_2m_max: dates.map(() => 72), temperature_2m_min: dates.map(() => 55) },
});
const openMeteoDaily = (timezone: string, dates: string[]): Record<string, Fn> =>
  ({ ...describeCode, getForecast: resolves(dailyBody(timezone, dates)) });

const REGINA_HOURS = Array.from({ length: 24 }, (_, i) => `2026-01-10T${String(i).padStart(2, '0')}:00`);
/** The temperature of a row is its index: 14 °F is the 2 PM row of an hourly table. */
const hourlyBody = {
  elevation: 577,
  timezone: 'America/Regina',
  daily: { time: ['2026-01-10'] },
  hourly: { time: REGINA_HOURS, temperature_2m: REGINA_HOURS.map((_, i) => i) },
};

const metnoAnswer = (timezone: string) => ({
  timezone,
  elevationM: 20,
  days: ['2026-09-11', '2026-09-12'].map((date) => ({
    date,
    startsAt: `${date}T04:00:00.000Z`,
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
  })),
  completeDayCount: 2,
  entriesSeen: 8,
  entriesAggregated: 8,
  entriesTrimmed: false,
});

const QUARTERS = [
  '2026-10-01T19:30', '2026-10-01T19:45', '2026-10-01T20:00', '2026-10-01T20:15',
  '2026-10-01T20:30', '2026-10-01T20:45', '2026-10-01T21:00', '2026-10-01T21:15',
];
const nowcast = {
  status: 'covered',
  model: 'gfs_hrrr',
  response: {
    utc_offset_seconds: -14400,
    timezone: 'America/Detroit',
    minutely_15: { time: QUARTERS, precipitation: QUARTERS.map(() => 0.4) },
  },
};

const MODELS = ['gfs_seamless', 'ecmwf_ifs025', 'icon_seamless', 'gem_seamless', 'ukmo_seamless', 'best_match'];
const comparison = {
  elevation: 1600,
  timezone: 'America/Denver',
  daily: Object.fromEntries([
    ['time', ['2026-08-18']],
    ...MODELS.flatMap((model, i) => [
      [`temperature_2m_max_${model}`, [84 + i]],
      [`temperature_2m_min_${model}`, [62 + i]],
      [`precipitation_sum_${model}`, [0]],
      [`wind_speed_10m_max_${model}`, [10]],
      [`weather_code_${model}`, [2]],
    ]),
  ]) as Record<string, unknown>,
};
const ensemble = {
  elevation: 1600,
  timezone: 'America/Denver',
  daily: Object.fromEntries([
    ['time', ['2026-08-18']],
    ['temperature_2m_max', [84]],
    ['temperature_2m_min', [62]],
    ['weather_code', [2]],
    ...Array.from({ length: 50 }, (_, i) => String(i + 1).padStart(2, '0')).flatMap((member, i) => [
      [`temperature_2m_max_member${member}`, [82 + i / 12]],
      [`temperature_2m_min_member${member}`, [60 + i / 12]],
      [`precipitation_sum_member${member}`, [0]],
      [`wind_speed_10m_max_member${member}`, [10]],
      [`weather_code_member${member}`, [2]],
    ]),
  ]) as Record<string, unknown>,
};

const PATHS: Path[] = [
  {
    name: 'Open-Meteo outside the US, daily',
    now: '2026-09-11T12:00:00Z',
    args: TOKYO,
    services: () => ({ openMeteo: openMeteoDaily('Asia/Tokyo', ['2026-09-11', '2026-09-12']) }),
    marker: '**Timezone:** Asia/Tokyo',
  },
  {
    name: 'Open-Meteo outside the US, hourly',
    now: '2026-01-10T20:20:00Z',
    args: { ...REGINA, granularity: 'hourly', source: 'openmeteo', days: 1, units: 'imperial' },
    services: () => ({ openMeteo: { ...describeCode, getForecast: resolves(hourlyBody) } }),
    marker: '**Temperature:** 14°F',
  },
  {
    name: 'Open-Meteo forced at a US point',
    now: '2026-09-11T12:00:00Z',
    args: { ...SEATTLE, source: 'openmeteo' },
    services: () => ({ openMeteo: openMeteoDaily('America/Los_Angeles', ['2026-09-11', '2026-09-12']) }),
    marker: '**Timezone:** America/Los_Angeles',
  },
  {
    name: 'NOAA refuses and Open-Meteo answers',
    now: '2026-09-11T12:00:00Z',
    args: TORONTO,
    services: () => ({
      noaa: { getPointData: rejects(refusal()) },
      openMeteo: openMeteoDaily('America/Toronto', ['2026-09-11', '2026-09-12']),
    }),
    marker: '*NOAA does not cover this location; showing Open-Meteo model data instead.*',
  },
  {
    name: 'Open-Meteo fails and MET Norway answers',
    now: '2026-09-11T12:00:00Z',
    args: TOKYO,
    services: () => ({
      openMeteo: { ...describeCode, getForecast: rejects(outage()) },
      metno: { getForecast: resolves(metnoAnswer('Asia/Tokyo')) },
    }),
    marker: '*Open-Meteo is not responding; showing MET Norway model data instead.*',
  },
  {
    name: 'NOAA refuses, Open-Meteo fails and MET Norway answers',
    now: '2026-09-11T12:00:00Z',
    args: TORONTO,
    services: () => ({
      noaa: { getPointData: rejects(refusal()) },
      openMeteo: { ...describeCode, getForecast: rejects(outage()) },
      metno: { getForecast: resolves(metnoAnswer('America/Toronto')) },
    }),
    marker: '*NOAA does not cover this location and Open-Meteo is not responding; showing MET Norway model data instead.*',
  },
  {
    name: 'a slow NOAA hands the forecast to MET Norway',
    now: '2026-09-11T12:00:00Z',
    args: SEATTLE,
    services: () => ({
      noaa: { getPointData: hangs },
      metno: { getForecast: resolves(metnoAnswer('America/Los_Angeles')) },
    }),
    marker: '*NOAA did not answer in time; showing MET Norway model data instead.*',
    handoff: true,
  },
  {
    name: 'minutely, covered',
    now: '2026-10-01T23:35:00Z',
    args: { latitude: 43.8195, longitude: -84.7686, granularity: 'minutely' },
    services: () => ({ openMeteo: { getNowcast: resolves(nowcast) } }),
    marker: '| Time | Precipitation |',
  },
  {
    name: 'minutely, not covered',
    now: '2026-10-01T23:35:00Z',
    args: { ...TOKYO, granularity: 'minutely' },
    services: () => ({ openMeteo: { getNowcast: resolves({ status: 'not-covered' }) } }),
    marker: 'No 15-minute precipitation model covers this location.',
  },
  {
    name: 'compare_models',
    now: '2026-08-18T12:00:00Z',
    args: { latitude: 39.7392, longitude: -104.9903, compare_models: true },
    services: () => ({ openMeteo: { ...describeCode, getModelComparison: resolves(comparison) } }),
    marker: '# Weather Forecast (Model Comparison)',
  },
  {
    name: 'ensemble_spread',
    now: '2026-08-18T12:00:00Z',
    args: { latitude: 39.7392, longitude: -104.9903, ensemble_spread: true },
    services: () => ({ openMeteo: { ...describeCode, getEnsembleSpread: resolves(ensemble) } }),
    marker: '# Weather Forecast (Ensemble Spread)',
  },
];

/** `severe` undefined leaves the option out. */
async function answer(
  path: Pick<Path, 'args' | 'services' | 'now' | 'handoff'>,
  severe: boolean | undefined
): Promise<string> {
  vi.useFakeTimers({ toFake: path.handoff ? ['Date', 'setTimeout', 'clearTimeout'] : ['Date'] });
  vi.setSystemTime(Date.parse(path.now));
  const { noaa, openMeteo, metno, spc } = path.services();
  const call = () => handleGetForecast(
    { ...path.args, ...(severe === undefined ? {} : { include_severe_weather: severe }) },
    (noaa ?? {}) as never, (openMeteo ?? {}) as never, NONE, NONE,
    undefined, undefined, undefined, metno as never, spc as never
  );
  if (!path.handoff) {
    return textOf(await call());
  }
  const pending = runWithToolBudget(55_000, call, { now: () => Date.now() });
  await vi.advanceTimersByTimeAsync(60_000);
  return textOf(await pending);
}

const NOAA_POINTS = { properties: { gridId: 'TEST', gridX: 1, gridY: 1, timeZone: 'America/Los_Angeles' } };
const NOAA_FORECAST = {
  properties: {
    units: 'us',
    updateTime: '2026-09-11T12:00:00+00:00',
    elevation: { unitCode: 'wmoUnit:m', value: 10 },
    periods: [{
      number: 1,
      name: 'Today',
      startTime: '2026-09-11T06:00:00-07:00',
      endTime: '2026-09-11T18:00:00-07:00',
      isDaytime: true,
      temperature: 60,
      temperatureUnit: 'F',
      temperatureTrend: null,
      probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
      windSpeed: '5 mph',
      windDirection: 'N',
      icon: '',
      shortForecast: 'Sunny',
      detailedForecast: 'Sunny throughout.',
    }],
  },
};

const noaaServices = (getGridpointData: Fn) => (): Services => ({
  noaa: {
    getPointData: resolves(NOAA_POINTS),
    getForecast: resolves(NOAA_FORECAST),
    getGridpointData,
    getGridpointDataByCoordinates: rejects(new Error('not needed for this fixture')),
  },
});

const THUNDER_GRID = {
  properties: { probabilityOfThunder: { values: [{ validTime: '2026-09-11T13:00:00+00:00/PT3H', value: 30 }] } },
};

describe('get_forecast include_severe_weather: a forecast that is not from NOAA', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(PATHS)('adds the line below the forecast and changes nothing else: $name', async (path) => {
    const without = await answer(path, undefined);
    expect(without).toContain(path.marker);
    expect(without).not.toContain('include_severe_weather');
    // One newline ends the body, so the line's own leading newline makes an empty line.
    expect(without).toMatch(/[^\n]\n$/);

    expect(await answer(path, true)).toBe(`${without}\n${LINE}\n`);
    expect(await answer(path, false)).toBe(without);
  });

  it('puts the line above the SPC outlook line', async () => {
    const outlook = parseSpcCategoricalOutlook(JSON.parse(readFileSync(
      fileURLToPath(new URL('../fixtures/spc-day1-20260428-1300-cat.json', import.meta.url)), 'utf8')));
    const quiet = parseSpcCategoricalOutlook({ type: 'FeatureCollection', features: [] });
    const spcPath = {
      now: '2026-04-28T14:00:00Z',
      args: { ...ST_LOUIS, source: 'openmeteo' },
      services: (): Services => ({
        openMeteo: openMeteoDaily('America/Chicago', ['2026-04-28', '2026-04-29']),
        spc: { getDayOutlook: async (day) => (day === 1 ? outlook : quiet) },
      }),
    };
    const without = await answer(spcPath, undefined);
    const spcAt = without.indexOf('\n⛈️ **SPC convective outlook:** Marginal Risk');
    expect(spcAt).toBeGreaterThan(0);
    expect(await answer(spcPath, true)).toBe(
      `${without.slice(0, spcAt)}\n${LINE}\n${without.slice(spcAt)}`);
  });

  it.each([
    ['auto', 'the section', resolves(THUNDER_GRID), '⚡ **Thunderstorms:** 30% chance'],
    ['noaa', 'the section', resolves(THUNDER_GRID), '⚡ **Thunderstorms:** 30% chance'],
    ['auto', 'the note of a failed grid read', rejects(new Error('grid down')),
      '*Note: Severe weather probability data could not be retrieved right now; try again later. This is not an all-clear. Call get_alerts for official warnings.*'],
  ] as const)('leaves the line out of a NOAA answer, source %s: %s', async (source, _label, grid, printed) => {
    const text = await answer({ now: '2026-09-11T12:00:00Z', args: { ...SEATTLE, source }, services: noaaServices(grid) }, true);
    expect(text).toContain(printed);
    expect(text).not.toContain(LINE);
    expect(text).not.toContain('include_severe_weather');
  });

  it('throws the error of a failed forecast as before, without the line', async () => {
    const failing = {
      now: '2026-09-11T12:00:00Z',
      args: TOKYO,
      services: (): Services => ({
        openMeteo: { ...describeCode, getForecast: rejects(outage()) },
        metno: { getForecast: rejects(new Error('MET Norway forecast is not available')) },
      }),
    };
    const errorOf = async (severe: boolean | undefined): Promise<unknown> =>
      answer(failing, severe).then(() => undefined, (error: unknown) => error);
    const before = await errorOf(undefined);
    expect(before).toBeInstanceOf(ServiceUnavailableError);
    const after = await errorOf(true);
    expect(after).toEqual(before);
    expect(String((after as Error).message)).not.toContain('include_severe_weather');
  });
});
