/**
 * Environment Canada's city forecast in `get_forecast` (T4 of
 * .devdocs/plan-canada-city-forecast-impl.md).
 *
 * Most rows drive `handleGetForecast` with plain fakes and the real section, parser and copy, once
 * without the sixteenth argument and once with it. The shorter call is the text of today, so each
 * row compares the whole difference and not a phrase in the report (G96). The last block goes
 * through the real dispatch, because only its `get_forecast` arm passes the argument.
 *
 * Clock (G67): 2026-12-21T16:01:30Z, the moment of the captures. The timers are faked in every
 * handler row and cleared after it, so no real 6 s wait or late log line reaches another test. No
 * service with a cleanup interval is built under them (G133). `settle()` takes real event-loop
 * turns, and advances no timer.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as hop } from 'node:timers/promises';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Pinned before the static imports below evaluate (G61, G158).
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'forecast-city-forecast-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { handleGetForecast, METNO_BUDGET_RESERVE_MS } from '../../src/handlers/forecastHandler.js';
import type { CityForecastDeps } from '../../src/handlers/cityForecastSection.js';
import { createWeatherServer, clearServiceCaches } from '../../src/server/weatherServer.js';
import { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { EcccCityForecastService } from '../../src/services/ecccCityForecast.js';
import { LocationStore } from '../../src/services/locationStore.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MetnoService } from '../../src/services/metno.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type { MetnoDailyAggregate } from '../../src/utils/metnoParse.js';
import {
  formatCityForecastSection,
  parseCityForecasts,
  selectCityForecast,
  type CityForecastPlace
} from '../../src/utils/cityForecast.js';
import { COMPARISON_MODELS } from '../../src/utils/modelComparison.js';
import { markNoaaProductFailure } from '../../src/utils/noaaProductFailure.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { resolveUnitPreferences } from '../../src/utils/unitPreferences.js';
import { DataNotFoundError, ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';
import { textOf } from '../helpers/toolResult.js';

const NOW = Date.parse('2026-12-21T16:01:30.000Z');

type Point = { latitude: number; longitude: number };
type Units = 'imperial' | 'metric';

const OTTAWA: Point = { latitude: 45.4215, longitude: -75.6972 };
const IQALUIT: Point = { latitude: 63.7467, longitude: -68.517 };
const SEATTLE: Point = { latitude: 47.6062, longitude: -122.3321 };
const DETROIT: Point = { latitude: 42.3314, longitude: -83.0458 };
const LONDON: Point = { latitude: 51.5074, longitude: -0.1278 };
const DENVER: Point = { latitude: 39.7392, longitude: -104.9903 };
const KUALA_LUMPUR: Point = { latitude: 3.139, longitude: 101.6869 };

function capture(name: string): CityForecastPlace[] {
  return parseCityForecasts(
    JSON.parse(readFileSync(new URL(`../fixtures/eccc-city-forecast/${name}.json`, import.meta.url), 'utf8')) as unknown
  );
}

const OTTAWA_PLACES = capture('ottawa');
const DETROIT_PLACES = capture('detroit');

/** The captured Ottawa forecast under another place's name, for a point with no capture. */
function placeAt(name: string, latitude: number, longitude: number): CityForecastPlace[] {
  const ottawa = OTTAWA_PLACES.find((place) => place.name === 'Ottawa');
  if (ottawa === undefined) throw new Error('the Ottawa capture has no Ottawa');
  return [{ ...ottawa, name, region: `${name} region`, latitude, longitude }];
}

const IQALUIT_PLACES = placeAt('Iqaluit', 63.75, -68.52);
const SEATTLE_PLACES = placeAt('Near Seattle', 47.61, -122.33);

const HEADING_START = '## Environment Canada forecast: ';
const FORECAST_HEADING = '# Weather Forecast (Daily)';
const NOAA_FOOTER = '*Data source: NOAA National Weather Service (US)*';
const OPENMETEO_FOOTER = '*Data source: Open-Meteo (Global)*';
const NOAA_REFUSED_NOTE = '*NOAA does not cover this location; showing Open-Meteo model data instead.*';
const NOAA_PRODUCT_NOTE =
  '*NOAA could not provide its forecast for this location; showing Open-Meteo model data instead.*';
const METNO_NOTE = '*Open-Meteo is not responding; showing MET Norway model data instead.*';
const NOAA_REFUSED_METNO_NOTE =
  '*NOAA does not cover this location and Open-Meteo is not responding; showing MET Norway model data instead.*';
const NOAA_SLOW_METNO_NOTE = '*NOAA did not answer in time; showing MET Norway model data instead.*';

/** The whole section, from the same captured instant. Its copy is pinned in city-forecast.test.ts. */
function sectionFor(places: CityForecastPlace[], point: Point, zone: string, units: Units, days: number): string {
  const selected = selectCityForecast(places, point.latitude, point.longitude, NOW, days);
  if (selected === null) throw new Error('no place to show at the point');
  return formatCityForecastSection(selected, resolveUnitPreferences({ units }), zone);
}

const iqaluitSection = (units: Units = 'imperial', days = 7): string =>
  sectionFor(IQALUIT_PLACES, IQALUIT, 'America/Iqaluit', units, days);
const ottawaSection = (units: Units = 'imperial', days = 7): string =>
  sectionFor(OTTAWA_PLACES, OTTAWA, 'America/Toronto', units, days);

const DATES = ['2026-12-21', '2026-12-22', '2026-12-23'];

function openMeteoForecast(): OpenMeteoForecastResponse {
  return {
    latitude: 45.42,
    longitude: -75.7,
    generationtime_ms: 0.1,
    utc_offset_seconds: -18000,
    timezone: 'America/Toronto',
    timezone_abbreviation: 'EST',
    elevation: 70,
    daily: {
      time: DATES,
      temperature_2m_max: [30, 31, 32],
      temperature_2m_min: [14, 15, 16]
    },
    hourly: { time: ['2026-12-21T12:00', '2026-12-21T13:00'], temperature_2m: [25, 26] }
  };
}

function solarResponse(): OpenMeteoForecastResponse {
  return {
    ...openMeteoForecast(),
    daily: {
      time: DATES,
      shortwave_radiation_sum: [4, 5.3, 6],
      sunshine_duration: [2880, 6000, 9000],
      daylight_duration: [31200, 31200, 31200]
    },
    daily_units: { time: 'iso8601', shortwave_radiation_sum: 'MJ/m²' }
  } as OpenMeteoForecastResponse;
}

/** The daily series of every model or member, under the suffixes Open-Meteo gives them. */
function suffixedResponse(suffixes: string[]): unknown {
  const daily: Record<string, unknown> = { time: DATES };
  suffixes.forEach((suffix, i) => {
    const high = 28 + (i % 4);
    daily[`temperature_2m_max${suffix}`] = DATES.map(() => high);
    daily[`temperature_2m_min${suffix}`] = DATES.map(() => high - 16);
    daily[`precipitation_sum${suffix}`] = DATES.map(() => 0);
    daily[`precipitation_probability_max${suffix}`] = DATES.map(() => 5);
    daily[`wind_speed_10m_max${suffix}`] = DATES.map(() => 8);
    daily[`weather_code${suffix}`] = DATES.map(() => 2);
  });
  return { ...openMeteoForecast(), hourly: undefined, daily };
}

function openMeteoFake() {
  const members = Array.from({ length: 50 }, (_, i) => `_member${String(i + 1).padStart(2, '0')}`);
  return {
    getForecast: vi.fn(async () => openMeteoForecast()),
    getSolarDaily: vi.fn(async () => solarResponse()),
    getNowcast: vi.fn(async () => ({ status: 'not-covered', model: null })),
    getSeasonalAnomalies: vi.fn(async () => null),
    getModelComparison: vi.fn(async () =>
      suffixedResponse([...COMPARISON_MODELS.map((model) => `_${model}`), '_best_match'])
    ),
    getEnsembleSpread: vi.fn(async () => suffixedResponse(['', ...members])),
    getWeatherDescription: vi.fn((code: number) => `WX-${code}`)
  };
}

function noaaForecast() {
  return {
    properties: {
      units: 'us',
      generatedAt: '2026-12-21T10:00:00-05:00',
      updateTime: '2026-12-21T10:00:00-05:00',
      elevation: { unitCode: 'wmoUnit:m', value: 180 },
      periods: [
        {
          number: 1,
          name: 'Today',
          startTime: '2026-12-21T10:00:00-05:00',
          endTime: '2026-12-21T18:00:00-05:00',
          isDaytime: true,
          temperature: 30,
          temperatureUnit: 'F',
          temperatureTrend: null,
          probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
          windSpeed: '5 mph',
          windDirection: 'N',
          icon: '',
          shortForecast: 'Cloudy',
          detailedForecast: 'Cloudy throughout.'
        }
      ]
    }
  };
}

function noaaFake() {
  return {
    getPointData: vi.fn(async (): Promise<unknown> => ({
      properties: { gridId: 'DTX', gridX: 1, gridY: 1, timeZone: 'America/Detroit' }
    })),
    getForecast: vi.fn(async (): Promise<unknown> => noaaForecast()),
    getHourlyForecast: vi.fn(),
    getGridpointData: vi.fn().mockRejectedValue(new Error('not needed')),
    getGridpointDataByCoordinates: vi.fn().mockRejectedValue(new Error('not needed'))
  };
}

const coverageRefusal = () => new DataNotFoundError('NOAA', 'Unable to provide data for requested point');
const openMeteoOutage = () => new ServiceUnavailableError('OpenMeteo', 'unavailable');

/** NOAA refuses the point, as it does for Ottawa. */
function noaaRefusing() {
  const noaa = noaaFake();
  noaa.getPointData.mockImplementation(async () => {
    throw coverageRefusal();
  });
  return noaa;
}

/** `/points` answers and the forecast request after it fails. */
function noaaProductFailing() {
  const noaa = noaaFake();
  noaa.getForecast.mockImplementation(async () => {
    const error = new DataNotFoundError('NOAA', 'Not found');
    markNoaaProductFailure(error);
    throw error;
  });
  return noaa;
}

function openMeteoDown() {
  const openMeteo = openMeteoFake();
  openMeteo.getForecast.mockImplementation(async () => {
    throw openMeteoOutage();
  });
  return openMeteo;
}

function metnoFake() {
  return {
    getForecast: vi.fn(
      async () =>
        ({
          timezone: 'America/Toronto',
          elevationM: 70,
          days: DATES.map((date) => ({
            date,
            startsAt: `${date}T00:00:00.000-05:00`,
            hoursCovered: 24,
            complete: true,
            temperatureMaxC: -1,
            temperatureMinC: -9,
            temperatureBasis: 'window',
            precipitationMm: 0,
            precipitationProbabilityMaxPct: 10,
            windSpeedMaxMps: 4,
            windFromDirectionDeg: 180,
            symbolCode: 'partlycloudy_day'
          })),
          completeDayCount: 3,
          entriesSeen: 12,
          entriesAggregated: 12,
          entriesTrimmed: false
        }) as MetnoDailyAggregate
    )
  };
}

function never<T>(): Promise<T> {
  return new Promise<T>(() => undefined);
}

/** Resolves on the faked clock. */
function after(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cityFake(country: string | null, read: () => Promise<CityForecastPlace[]>) {
  const getForecastsNear = vi.fn(read);
  // A country-gated section is silent without a country, so every fake answers one (G257).
  const { service: nominatimService, reverseCountry } = nominatimWithMock(async () => country);
  const deps: CityForecastDeps = { service: { getForecastsNear }, nominatimService };
  return { deps, getForecastsNear, reverseCountry };
}

const cityAtIqaluit = () => cityFake('ca', async () => IQALUIT_PLACES);
const cityAtOttawa = () => cityFake('ca', async () => OTTAWA_PLACES);

interface Upstreams {
  openMeteo?: ReturnType<typeof openMeteoFake>;
  noaa?: ReturnType<typeof noaaFake>;
  metno?: ReturnType<typeof metnoFake>;
  locationStore?: LocationStore;
}

/** `city` has no default, so `undefined` is always written out: the fifteen-argument call (G95). */
function forecast(args: Record<string, unknown>, city: CityForecastDeps | undefined, upstreams: Upstreams = {}) {
  const head = [
    args,
    (upstreams.noaa ?? noaaFake()) as unknown as NOAAService,
    (upstreams.openMeteo ?? openMeteoFake()) as unknown as OpenMeteoService,
    upstreams.locationStore ?? ({} as LocationStore),
    {} as GeocodingService,
    { isAvailable: () => false } as unknown as NCEIService,
    undefined,
    undefined,
    upstreams.metno as unknown as MetnoService | undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined
  ] as const;
  return city === undefined ? handleGetForecast(...head) : handleGetForecast(...head, city);
}

/** Lets every step that is ready run, and moves no clock. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await hop();
}

/** The answer's text if the call settles with no timer advanced, else a failure rather than a hang. */
async function textWithNoTimer(call: ReturnType<typeof forecast>): Promise<string> {
  let text: string | undefined;
  void call.then((result) => {
    text = textOf(result);
  });
  await settle();
  if (text === undefined) throw new Error('the forecast is still waiting');
  return text;
}

/** One view of the difference: the text of today is an exact prefix, and the rest is the section. */
function expectAppended(text: string, today: string, section: string): void {
  expect(text.split('\n').filter((line) => line.startsWith(HEADING_START))).toHaveLength(1);
  expect(text.slice(0, today.length)).toBe(today);
  expect(text.slice(today.length)).toBe(`\n${section}\n`);
}

async function errorOf(call: Promise<unknown>): Promise<Error> {
  const outcome = await call.then(
    () => undefined,
    (error: unknown) => error
  );
  if (!(outcome instanceof Error)) throw new Error('expected the forecast to reject');
  return outcome;
}

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("get_forecast with Environment Canada's city forecast", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  describe('the section is the whole difference', () => {
    const routes = [
      {
        route: 'Iqaluit on auto', point: IQALUIT, source: 'auto', city: cityAtIqaluit, section: iqaluitSection,
        upstreams: (): Upstreams => ({}), says: OPENMETEO_FOOTER
      },
      {
        route: 'Iqaluit on openmeteo', point: IQALUIT, source: 'openmeteo', city: cityAtIqaluit, section: iqaluitSection,
        upstreams: (): Upstreams => ({}), says: OPENMETEO_FOOTER
      },
      {
        route: 'Ottawa after a NOAA coverage refusal', point: OTTAWA, source: 'auto', city: cityAtOttawa, section: ottawaSection,
        upstreams: (): Upstreams => ({ noaa: noaaRefusing() }), says: NOAA_REFUSED_NOTE
      },
      {
        route: 'Ottawa after a NOAA product failure', point: OTTAWA, source: 'auto', city: cityAtOttawa, section: ottawaSection,
        upstreams: (): Upstreams => ({ noaa: noaaProductFailing() }), says: NOAA_PRODUCT_NOTE
      },
      {
        route: 'Iqaluit on the MET Norway fallback', point: IQALUIT, source: 'auto', city: cityAtIqaluit, section: iqaluitSection,
        upstreams: (): Upstreams => ({ openMeteo: openMeteoDown(), metno: metnoFake() }), says: METNO_NOTE
      },
      {
        route: 'Ottawa refused, on the MET Norway fallback', point: OTTAWA, source: 'auto', city: cityAtOttawa, section: ottawaSection,
        upstreams: (): Upstreams => ({ noaa: noaaRefusing(), openMeteo: openMeteoDown(), metno: metnoFake() }),
        says: NOAA_REFUSED_METNO_NOTE
      }
    ];
    const cases = routes.flatMap((route) => (['imperial', 'metric'] as const).map((units) => ({ ...route, units })));

    it.each(cases)('$route, $units', async (row) => {
      const args = { ...row.point, source: row.source, units: row.units };
      const city = row.city();
      const before = textOf(await forecast(args, undefined, row.upstreams()));
      const after = textOf(await forecast(args, city.deps, row.upstreams()));

      expect(before.startsWith(FORECAST_HEADING)).toBe(true);
      expect(before).toContain(row.says);
      expectAppended(after, before, row.section(row.units));
      expect(city.getForecastsNear).toHaveBeenCalledTimes(1);
      expect(city.reverseCountry).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('the heading and the issue line, written out', async () => {
      const lines = textOf(await forecast({ ...OTTAWA, units: 'metric', time_format: '12h' }, cityAtOttawa().deps, { noaa: noaaRefusing() }))
        .split('\n');
      const at = lines.indexOf('## Environment Canada forecast: Ottawa (2.5 km away)');
      expect(at).toBeGreaterThan(0);
      expect(lines[at + 2]).toBe(
        '*For the region Ottawa North - Kanata - Orléans, issued Dec 21, 2026, 11:00 AM EST. ' +
          "The text is Environment Canada's own, in metric units.*"
      );
    });
  });

  describe('the MET Norway handoff', () => {
    const BUDGET_MS = 55_000;
    const HANDOFF_AT_MS = BUDGET_MS - METNO_BUDGET_RESERVE_MS;

    /** One call inside a tool budget on the faked clock, carried to `advanceMs`. */
    async function budgeted(
      point: Point,
      city: CityForecastDeps | undefined,
      upstreams: Upstreams,
      advanceMs: number
    ): Promise<string> {
      vi.setSystemTime(NOW);
      let text: string | undefined;
      const call = runWithToolBudget(BUDGET_MS, () => forecast({ ...point }, city, upstreams), { now: () => Date.now() });
      void call.then((result) => {
        text = textOf(result);
      });
      await vi.advanceTimersByTimeAsync(advanceMs);
      if (text === undefined) throw new Error('the forecast is still waiting');
      return text;
    }

    function noaaAfter(ms: number) {
      const noaa = noaaFake();
      noaa.getForecast.mockImplementation(async () => {
        await after(ms);
        return noaaForecast();
      });
      return noaa;
    }

    function noaaStalled() {
      const noaa = noaaFake();
      noaa.getForecast.mockImplementation(() => never());
      return noaa;
    }

    function openMeteoStalled() {
      const openMeteo = openMeteoFake();
      openMeteo.getForecast.mockImplementation(() => never());
      return openMeteo;
    }

    it.each([
      {
        what: 'NOAA is still loading', point: OTTAWA, city: cityAtOttawa, section: ottawaSection,
        upstreams: (): Upstreams => ({ noaa: noaaStalled(), metno: metnoFake() }), says: NOAA_SLOW_METNO_NOTE
      },
      {
        what: 'NOAA refused and Open-Meteo is still loading', point: OTTAWA, city: cityAtOttawa, section: ottawaSection,
        upstreams: (): Upstreams => ({ noaa: noaaRefusing(), openMeteo: openMeteoStalled(), metno: metnoFake() }),
        says: NOAA_REFUSED_METNO_NOTE
      },
      {
        what: 'Open-Meteo alone is still loading', point: IQALUIT, city: cityAtIqaluit, section: iqaluitSection,
        upstreams: (): Upstreams => ({ openMeteo: openMeteoStalled(), metno: metnoFake() }), says: METNO_NOTE
      }
    ])('MET Norway wins while $what: the section is added, at the same instant', async (row) => {
      const before = await budgeted(row.point, undefined, row.upstreams(), HANDOFF_AT_MS);
      const after = await budgeted(row.point, row.city().deps, row.upstreams(), HANDOFF_AT_MS);
      expect(before).toContain(row.says);
      expectAppended(after, before, row.section());
    });

    it('MET Norway starts and loses to a NOAA answer: no section', async () => {
      const upstreams = (): Upstreams => {
        const metno = metnoFake();
        metno.getForecast.mockImplementation(() => never());
        return { noaa: noaaAfter(HANDOFF_AT_MS + 3_000), metno };
      };
      const used = upstreams();
      const before = await budgeted(OTTAWA, undefined, upstreams(), HANDOFF_AT_MS + 3_000);
      const after = await budgeted(OTTAWA, cityAtOttawa().deps, used, HANDOFF_AT_MS + 3_000);
      expect(used.metno?.getForecast).toHaveBeenCalledTimes(1);
      expect(before).toContain(NOAA_FOOTER);
      expect(after).toBe(before);
    });

    it('MET Norway starts and loses to Open-Meteo after a NOAA refusal: the section is added', async () => {
      const upstreams = (): Upstreams => {
        const metno = metnoFake();
        metno.getForecast.mockImplementation(() => never());
        const openMeteo = openMeteoFake();
        openMeteo.getForecast.mockImplementation(async () => {
          await after(HANDOFF_AT_MS + 3_000);
          return openMeteoForecast();
        });
        return { noaa: noaaRefusing(), openMeteo, metno };
      };
      const used = upstreams();
      const before = await budgeted(OTTAWA, undefined, upstreams(), HANDOFF_AT_MS + 3_000);
      const text = await budgeted(OTTAWA, cityAtOttawa().deps, used, HANDOFF_AT_MS + 3_000);
      expect(used.metno?.getForecast).toHaveBeenCalledTimes(1);
      expect(before).toContain(NOAA_REFUSED_NOTE);
      expectAppended(text, before, ottawaSection());
    });
  });

  describe('a NOAA answer never waits for the section or shows it', () => {
    const points = [
      { place: 'Seattle', point: SEATTLE, places: SEATTLE_PLACES },
      { place: 'Detroit', point: DETROIT, places: DETROIT_PLACES }
    ];

    it.each(points)('$place with a section that never settles: the same text, no timer advanced', async ({ point }) => {
      const city = cityFake('us', () => never());
      const before = await textWithNoTimer(forecast({ ...point }, undefined));
      const after = await textWithNoTimer(forecast({ ...point }, city.deps));

      expect(before).toContain(NOAA_FOOTER);
      expect(after).toBe(before);
      // The section did start: one unseen request, still open (G270).
      expect(city.getForecastsNear).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(1);
    });

    it.each(points)('$place with a ready section and a country of ca: still no section', async ({ point, places }) => {
      const city = cityFake('ca', async () => places);
      const before = textOf(await forecast({ ...point }, undefined));
      const after = textOf(await forecast({ ...point }, city.deps));
      await settle();

      expect(before).toContain(NOAA_FOOTER);
      expect(after).toBe(before);
      expect(city.reverseCountry).toHaveBeenCalledTimes(1);

      // The same fake does give a section where Open-Meteo answers.
      const forced = textOf(await forecast({ ...point, source: 'openmeteo' }, city.deps));
      expect(forced.split('\n').some((line) => line.startsWith(HEADING_START))).toBe(true);
    });
  });

  it('include_solar and include_discussion: body, city forecast, solar, discussion', async () => {
    const args = { ...IQALUIT, include_solar: true, include_discussion: true };
    const before = textOf(await forecast(args, undefined));
    const after = textOf(await forecast(args, cityAtIqaluit().deps));

    const headings = after.split('\n').filter((line) => /^##? /.test(line) && !/^## \w+, /.test(line));
    expect(headings).toHaveLength(4);
    expect(headings[0]).toBe(FORECAST_HEADING);
    expect(headings[1]?.startsWith(`${HEADING_START}Iqaluit (`)).toBe(true);
    expect(headings.slice(2)).toEqual(['## Solar', '## Forecast discussion']);

    const solarAt = before.indexOf('\n## Solar\n');
    expect(solarAt).toBeGreaterThan(0);
    expect(after).toBe(`${before.slice(0, solarAt)}\n${iqaluitSection()}\n${before.slice(solarAt)}`);
  });

  it.each([
    { days: 1, periods: 2 },
    { days: 3, periods: 6 },
    { days: 7, periods: 13 },
    { days: 16, periods: 13 }
  ])('days: $days shows $periods periods', async ({ days, periods }) => {
    const before = textOf(await forecast({ ...IQALUIT, days }, undefined));
    const after = textOf(await forecast({ ...IQALUIT, days }, cityAtIqaluit().deps));
    expectAppended(after, before, iqaluitSection('imperial', days));
    expect(after.slice(before.length).split('\n').filter((line) => line.startsWith('- **'))).toHaveLength(periods);
  });

  it.each(['summary', 'full'])('detail: %s gives the same section', async (detail) => {
    const before = textOf(await forecast({ ...IQALUIT, detail }, undefined));
    const after = textOf(await forecast({ ...IQALUIT, detail }, cityAtIqaluit().deps));
    expectAppended(after, before, iqaluitSection());
  });

  it.each([
    { view: 'hourly', extra: { granularity: 'hourly' }, heading: '# Weather Forecast (Hourly)' },
    { view: 'minutely', extra: { granularity: 'minutely' }, heading: '# 15-Minute Precipitation Nowcast' },
    { view: 'seasonal', extra: { granularity: 'seasonal' }, heading: '# Seasonal Outlook (Monthly)' },
    { view: 'compare_models', extra: { compare_models: true }, heading: '# Weather Forecast (Model Comparison)' },
    { view: 'ensemble_spread', extra: { ensemble_spread: true }, heading: '# Weather Forecast (Ensemble Spread)' }
  ])('$view at Ottawa is unchanged and asks nothing', async ({ extra, heading }) => {
    const city = cityAtOttawa();
    const before = textOf(await forecast({ ...OTTAWA, ...extra }, undefined, { noaa: noaaRefusing() }));
    const after = textOf(await forecast({ ...OTTAWA, ...extra }, city.deps, { noaa: noaaRefusing() }));
    await settle();

    expect(before.split('\n')[0]).toBe(heading);
    expect(after).toBe(before);
    expect(city.getForecastsNear).not.toHaveBeenCalled();
    expect(city.reverseCountry).not.toHaveBeenCalled();
  });

  it('source "noaa" at Ottawa, answered or refused, is unchanged and asks nothing', async () => {
    const args = { ...OTTAWA, source: 'noaa' };
    const city = cityAtOttawa();
    const before = textOf(await forecast(args, undefined));
    expect(before).toContain(NOAA_FOOTER);
    expect(textOf(await forecast(args, city.deps))).toBe(before);

    const refusedBefore = await errorOf(forecast(args, undefined, { noaa: noaaRefusing() }));
    const refused = await errorOf(forecast(args, city.deps, { noaa: noaaRefusing() }));
    expect(refused).toBeInstanceOf(DataNotFoundError);
    expect(refused.message).toBe(refusedBefore.message);

    await settle();
    expect(city.getForecastsNear).not.toHaveBeenCalled();
    expect(city.reverseCountry).not.toHaveBeenCalled();
  });

  it.each([
    { place: 'London', point: LONDON, footer: OPENMETEO_FOOTER },
    { place: 'Denver', point: DENVER, footer: NOAA_FOOTER },
    { place: 'Kuala Lumpur', point: KUALA_LUMPUR, footer: OPENMETEO_FOOTER }
  ])('$place is unchanged and asks nothing', async ({ point, footer }) => {
    const city = cityFake('ca', async () => placeAt('Here', point.latitude, point.longitude));
    const before = textOf(await forecast({ ...point }, undefined));
    const after = textOf(await forecast({ ...point }, city.deps));
    await settle();

    expect(before).toContain(footer);
    expect(after).toBe(before);
    expect(city.getForecastsNear).not.toHaveBeenCalled();
    expect(city.reverseCountry).not.toHaveBeenCalled();
  });

  it('a failed Environment Canada request leaves the answer as it was, with no error flag', async () => {
    const city = cityFake('ca', async () => {
      throw new Error('ECCC city forecast request timed out');
    });
    const before = textOf(await forecast({ ...IQALUIT }, undefined));
    const result = await forecast({ ...IQALUIT }, city.deps);

    expect(city.getForecastsNear).toHaveBeenCalledTimes(1);
    expect(textOf(result)).toBe(before);
    expect('isError' in result).toBe(false);
  });

  it.each([
    { what: 'source', extra: { source: 'eccc' }, says: 'source' },
    { what: 'days', extra: { days: 99 }, says: 'days' },
    { what: 'unit', extra: { units: 'kelvin' }, says: 'units' }
  ])('an invalid $what is refused as today, and nothing is asked', async ({ extra, says }) => {
    const city = cityAtIqaluit();
    const before = await errorOf(forecast({ ...IQALUIT, ...extra }, undefined));
    const after = await errorOf(forecast({ ...IQALUIT, ...extra }, city.deps));
    await settle();

    expect(before.message).toContain(says);
    expect(after.message).toBe(before.message);
    expect(after.constructor).toBe(before.constructor);
    expect(city.getForecastsNear).not.toHaveBeenCalled();
    expect(city.reverseCountry).not.toHaveBeenCalled();
  });

  it('a failed forecast rejects at once while the Environment Canada request is still open', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    let failCity: (error: Error) => void = () => undefined;
    try {
      const city = cityFake('ca', () => new Promise((_, reject) => { failCity = reject; }));
      const openMeteo = openMeteoFake();
      const failure = openMeteoOutage();
      openMeteo.getForecast.mockRejectedValue(failure);

      let rejectedWith: unknown;
      void forecast({ ...IQALUIT }, city.deps, { openMeteo }).catch((error: unknown) => {
        rejectedWith = error;
      });
      await settle();

      expect(city.getForecastsNear).toHaveBeenCalledTimes(1);
      expect(rejectedWith).toBe(failure);

      // The open request now fails with nobody waiting for the section. This also ends its timer.
      failCity(new Error('ECCC city forecast request timed out'));
      await settle();
      expect(unhandled).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('the forecast and the Environment Canada request overlap', async () => {
    let answerCity: (places: CityForecastPlace[]) => void = () => undefined;
    let answerForecast: (response: OpenMeteoForecastResponse) => void = () => undefined;
    const city = cityFake('ca', () => new Promise((resolve) => { answerCity = resolve; }));
    const openMeteo = openMeteoFake();
    openMeteo.getForecast.mockImplementation(() => new Promise((resolve) => { answerForecast = resolve; }));

    const call = forecast({ ...IQALUIT }, city.deps, { openMeteo });
    await settle();
    const started = [openMeteo.getForecast.mock.calls.length, city.getForecastsNear.mock.calls.length];
    answerCity(IQALUIT_PLACES);
    answerForecast(openMeteoForecast());

    expect(started).toEqual([1, 1]);
    expect(textOf(await call).endsWith(`\n${iqaluitSection()}\n`)).toBe(true);
  });

  it('a saved place in Canada needs no country lookup, and its location line stays first', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'weather-mcp-forecast-city-'));
    try {
      const file = join(dir, 'locations.json');
      writeFileSync(
        file,
        JSON.stringify({
          office: {
            name: 'Iqaluit, Nunavut',
            ...IQALUIT,
            country_code: 'CA',
            saved_at: '2026-12-01T00:00:00.000Z',
            updated_at: '2026-12-01T00:00:00.000Z'
          }
        })
      );
      const city = cityAtIqaluit();
      const locationStore = new LocationStore(file);
      const before = textOf(await forecast({ location_name: 'office' }, undefined, { locationStore }));
      const after = textOf(await forecast({ location_name: 'office' }, city.deps, { locationStore }));

      expect(after.startsWith('**Location:** ')).toBe(true);
      expectAppended(after, before, iqaluitSection());
      expect(city.getForecastsNear).toHaveBeenCalledTimes(1);
      expect(city.reverseCountry).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('through the MCP dispatch: get_forecast only, never the summary', () => {
  let tempDir: string;
  let client: Client;
  let cityReads: ReturnType<typeof vi.fn<() => Promise<CityForecastPlace[]>>>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    clearServiceCaches();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-city-dispatch-'));

    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('ca');
    vi.spyOn(NOAAService.prototype, 'getAlerts').mockResolvedValue({ features: [] } as never);
    vi.spyOn(OpenMeteoService.prototype, 'getForecast').mockImplementation(async () => openMeteoForecast());
    // The automatic heat lines: no hourly data, so no lines.
    vi.spyOn(OpenMeteoService.prototype, 'getThermalStressHours').mockRejectedValue(new Error('not needed'));
    cityReads = vi.fn(async () => IQALUIT_PLACES);
    vi.spyOn(EcccCityForecastService.prototype, 'getForecastsNear').mockImplementation(cityReads);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({ locationStore: new LocationStore(join(tempDir, 'locations.json')) });
    await server.connect(serverTransport);
    client = new Client({ name: 'forecast-city-forecast-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    clearServiceCaches();
    rmSync(tempDir, { recursive: true, force: true });
    vi.useRealTimers();
  });

  async function call(name: string, args: Record<string, unknown>): Promise<string> {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError).toBeUndefined();
    return textOf(result as Parameters<typeof textOf>[0]);
  }

  it('get_forecast renders the section', async () => {
    const text = await call('get_forecast', { ...IQALUIT, units: 'imperial' });
    expect(text.startsWith(FORECAST_HEADING)).toBe(true);
    expect(text.endsWith(`\n${iqaluitSection()}\n`)).toBe(true);
    expect(cityReads).toHaveBeenCalledTimes(1);
  });

  it('get_weather_summary never asks for it, while its forecast section is present', async () => {
    const summary = await call('get_weather_summary', { ...IQALUIT, units: 'imperial', include: ['forecast'] });
    await settle();
    expect(summary).toContain('# Weather Summary');
    expect(summary).toContain('High 30°F / Low 14°F');
    expect(summary).not.toContain('## forecast (unavailable)');
    expect(summary).not.toContain('Environment Canada');
    expect(cityReads).not.toHaveBeenCalled();

    // The stub is live on the same server.
    await call('get_forecast', { ...IQALUIT, units: 'imperial' });
    expect(cityReads).toHaveBeenCalledTimes(1);
  });
});
