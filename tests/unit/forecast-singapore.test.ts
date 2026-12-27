/**
 * NEA's two-hour forecast in `get_forecast`.
 *
 * Most rows drive `handleGetForecast` with plain fakes and the real section, parser and copy, once with
 * seventeen arguments and once with eighteen. The shorter call is the text of today, so each row compares the whole
 * difference (G96). The last block goes through the real dispatch, because only its `get_forecast` arm passes the
 * argument. The section's entry point is a spy with the real one behind it, so "not started" is seen and not
 * inferred from a service that was not called (G325).
 *
 * Clock (G67): 2026-12-27T15:50:00Z, 11:50 PM in Singapore, the moment of the capture. The forecasts are in
 * Singapore time, so the hourly view starts at the running hour, 23:00.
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
  process.env.ANALYTICS_SALT = 'forecast-singapore-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

const { started } = vi.hoisted(() => ({ started: vi.fn() }));
vi.mock('../../src/handlers/singaporeForecastSection.js', async (importActual) => {
  const actual = await importActual<typeof import('../../src/handlers/singaporeForecastSection.js')>();
  return {
    ...actual,
    buildSingaporeForecastSection: (...args: Parameters<typeof actual.buildSingaporeForecastSection>) => {
      started();
      return actual.buildSingaporeForecastSection(...args);
    }
  };
});

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import type { SingaporeForecastDeps } from '../../src/handlers/singaporeForecastSection.js';
import { createWeatherServer, clearServiceCaches } from '../../src/server/weatherServer.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { NeaTwoHourForecastService } from '../../src/services/neaTwoHourForecast.js';
import { LocationStore } from '../../src/services/locationStore.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MetnoService } from '../../src/services/metno.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type { MetnoDailyAggregate } from '../../src/utils/metnoParse.js';
import {
  formatSingaporeForecastSection,
  parseNeaTwoHourForecast,
  selectNeaTwoHourForecast,
  type NeaTwoHourForecast
} from '../../src/utils/singaporeForecast.js';
import { COMPARISON_MODELS } from '../../src/utils/modelComparison.js';
import { resolveUnitPreferences } from '../../src/utils/unitPreferences.js';
import { DataNotFoundError, ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';
import { textOf } from '../helpers/toolResult.js';

const NOW = Date.parse('2026-12-27T15:50:00Z');
const BEDOK = { latitude: 1.325, longitude: 103.9289 };
const FILE = parseNeaTwoHourForecast(
  JSON.parse(readFileSync(new URL('../fixtures/nea-singapore/two-hour-forecast.json', import.meta.url), 'utf8'))
);
const HEADING = '## NEA two-hour forecast (Singapore): Bedok area';

type Units = 'imperial' | 'metric';
const UNITS: Units[] = ['imperial', 'metric'];

/** The whole section, for the captured file. Its copy is pinned in singapore-forecast.test.ts. */
function sectionFor(units: Units = 'imperial'): string {
  const selected = selectNeaTwoHourForecast(FILE, BEDOK.latitude, BEDOK.longitude, NOW);
  if (selected === null) throw new Error('the capture shows nothing at Bedok');
  return formatSingaporeForecastSection(selected, resolveUnitPreferences({ units }), NOW);
}

const DATES = ['2026-12-27', '2026-12-28', '2026-12-29'];

function openMeteoForecast(): OpenMeteoForecastResponse {
  return {
    latitude: 1.32,
    longitude: 103.93,
    generationtime_ms: 0.1,
    utc_offset_seconds: 28800,
    timezone: 'Asia/Singapore',
    timezone_abbreviation: '+08',
    elevation: 12,
    daily: { time: DATES, temperature_2m_max: [88, 87, 89], temperature_2m_min: [76, 75, 77] },
    hourly: { time: ['2026-12-27T23:00', '2026-12-28T00:00'], temperature_2m: [79, 78] }
  };
}

function solarResponse(): OpenMeteoForecastResponse {
  return {
    ...openMeteoForecast(),
    daily: {
      time: DATES,
      shortwave_radiation_sum: [14, 15.3, 16],
      sunshine_duration: [12880, 16000, 19000],
      daylight_duration: [43400, 43400, 43400]
    },
    daily_units: { time: 'iso8601', shortwave_radiation_sum: 'MJ/m²' }
  } as OpenMeteoForecastResponse;
}

/** The daily series of every model or member, under the suffixes Open-Meteo gives them. */
function suffixedResponse(suffixes: string[]): unknown {
  const daily: Record<string, unknown> = { time: DATES };
  suffixes.forEach((suffix, i) => {
    const high = 86 + (i % 4);
    daily[`temperature_2m_max${suffix}`] = DATES.map(() => high);
    daily[`temperature_2m_min${suffix}`] = DATES.map(() => high - 10);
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

function openMeteoDown() {
  const openMeteo = openMeteoFake();
  openMeteo.getForecast.mockRejectedValue(new ServiceUnavailableError('OpenMeteo', 'unavailable'));
  return openMeteo;
}

/** NOAA refuses Singapore, as it does live. */
function noaaRefusing() {
  const refuse = () => vi.fn().mockRejectedValue(new DataNotFoundError('NOAA', 'Unable to provide data for requested point'));
  return {
    getPointData: refuse(),
    getForecast: refuse(),
    getHourlyForecast: refuse(),
    getGridpointData: refuse(),
    getGridpointDataByCoordinates: refuse()
  };
}

function metnoFake() {
  return {
    getForecast: vi.fn(
      async () =>
        ({
          timezone: 'Asia/Singapore',
          elevationM: 12,
          days: DATES.map((date) => ({
            date,
            startsAt: `${date}T00:00:00.000+08:00`,
            hoursCovered: 24,
            complete: true,
            temperatureMaxC: 31,
            temperatureMinC: 25,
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

function neaFake(read: () => Promise<NeaTwoHourForecast> = async () => FILE) {
  const getForecast = vi.fn(read);
  // A country-gated section is silent without a country, so the fake answers one (G257).
  const { service: nominatimService, reverseCountry } = nominatimWithMock(async () => 'sg');
  const deps: SingaporeForecastDeps = { service: { getForecast }, nominatimService };
  return { deps, getForecast, reverseCountry };
}

interface Upstreams {
  openMeteo?: ReturnType<typeof openMeteoFake>;
  metno?: ReturnType<typeof metnoFake>;
  locationStore?: LocationStore;
}

/** `nea` has no default, so `undefined` is always written out: the seventeen-argument call (G95). */
function forecast(args: Record<string, unknown>, nea: SingaporeForecastDeps | undefined, upstreams: Upstreams = {}) {
  const head = [
    args,
    noaaRefusing() as unknown as NOAAService,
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
    undefined,
    undefined,
    undefined
  ] as const;
  return nea === undefined ? handleGetForecast(...head) : handleGetForecast(...head, nea);
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await hop();
}

async function errorOf(call: Promise<unknown>): Promise<Error> {
  const outcome = await call.then(() => undefined, (error: unknown) => error);
  if (!(outcome instanceof Error)) throw new Error('expected the forecast to reject');
  return outcome;
}

beforeEach(() => {
  started.mockClear();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("get_forecast with NEA's two-hour forecast", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  const NOT_COVERED = 'No 15-minute precipitation model covers this location.';
  const METNO_HOURLY = 'MET Norway publishes no hourly product through this fallback';
  const metnoRoute = (): Upstreams => ({ openMeteo: openMeteoDown(), metno: metnoFake() });
  const routes: Array<{ route: string; extra: Record<string, unknown>; upstreams: () => Upstreams; says: string[] }> = [
    { route: 'daily', extra: {}, upstreams: () => ({}), says: ['# Weather Forecast (Daily)', '88°F', 'Open-Meteo (Global)'] },
    { route: 'daily on openmeteo', extra: { source: 'openmeteo' }, upstreams: () => ({}), says: ['88°F'] },
    { route: 'hourly', extra: { granularity: 'hourly' }, upstreams: () => ({}), says: ['# Weather Forecast (Hourly)', '79°F', '78°F'] },
    { route: 'minutely', extra: { granularity: 'minutely' }, upstreams: () => ({}), says: [NOT_COVERED] },
    { route: 'daily on MET Norway', extra: {}, upstreams: metnoRoute, says: ['MET Norway model data'] },
    { route: 'hourly on MET Norway', extra: { granularity: 'hourly' }, upstreams: metnoRoute, says: [METNO_HOURLY] }
  ];
  const cases = routes.flatMap((route) => UNITS.map((units) => ({ ...route, units })));

  it.each(cases)('$route, $units: the section is the whole difference', async ({ extra, upstreams, says, units }) => {
    const args = { ...BEDOK, units, ...extra };
    const nea = neaFake();
    const before = textOf(await forecast(args, undefined, upstreams()));
    const after = textOf(await forecast(args, nea.deps, upstreams()));

    // The fake answers in one unit whatever is asked, so the degree sign is read without its letter.
    for (const text of says) expect(before).toContain(units === 'imperial' ? text : text.replace(/°F$/, '°'));
    expect(after.slice(0, before.length)).toBe(before);
    expect(after.slice(before.length)).toBe(`\n${sectionFor(units)}\n`);
    expect(after.split('\n').filter((line) => line === HEADING)).toHaveLength(1);
    expect(nea.getForecast.mock.calls).toEqual([[]]);
    expect(nea.reverseCountry).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    { view: 'seasonal', extra: { granularity: 'seasonal' }, heading: '# Seasonal Outlook (Monthly)' },
    { view: 'compare_models', extra: { compare_models: true }, heading: '# Weather Forecast (Model Comparison)' },
    { view: 'ensemble_spread', extra: { ensemble_spread: true }, heading: '# Weather Forecast (Ensemble Spread)' }
  ])('$view is unchanged and does not start it; a daily call does', async ({ extra, heading }) => {
    const nea = neaFake();
    const before = textOf(await forecast({ ...BEDOK, ...extra }, undefined));
    const after = textOf(await forecast({ ...BEDOK, ...extra }, nea.deps));
    await settle();
    expect(before.split('\n')[0]).toBe(heading);
    expect(after).toBe(before);
    expect(started).not.toHaveBeenCalled();
    expect(nea.getForecast).not.toHaveBeenCalled();

    await forecast({ ...BEDOK }, nea.deps);
    expect(started).toHaveBeenCalledTimes(1);
  });

  it('source "noaa" is refused as today and does not start it', async () => {
    const args = { ...BEDOK, source: 'noaa' };
    const nea = neaFake();
    const before = await errorOf(forecast(args, undefined));
    const after = await errorOf(forecast(args, nea.deps));
    await settle();
    expect(after).toBeInstanceOf(DataNotFoundError);
    expect(after.message).toBe(before.message);
    expect(started).not.toHaveBeenCalled();
  });

  it('stands before the solar section', async () => {
    const args = { ...BEDOK, include_solar: true };
    const before = textOf(await forecast(args, undefined));
    const after = textOf(await forecast(args, neaFake().deps));
    const solarAt = before.indexOf('\n## Solar\n');
    expect(solarAt).toBeGreaterThan(0);
    expect(after).toBe(`${before.slice(0, solarAt)}\n${sectionFor()}\n${before.slice(solarAt)}`);
  });

  it.each<[string, () => Promise<NeaTwoHourForecast>]>([
    ['the request fails', async () => { throw new Error('NEA two-hour forecast request timed out'); }],
    ['the period has ended', async () => ({ ...FILE, endMs: NOW })],
    ['the nearest area has no word', async () => ({
      ...FILE,
      areas: FILE.areas.map(({ word, ...area }) => (area.name === 'Bedok' ? area : { ...area, word }))
    })]
  ])('%s: the answer is as it was, with no error flag', async (_name, read) => {
    for (const extra of [{}, { granularity: 'hourly' }, { granularity: 'minutely' }]) {
      const nea = neaFake(read);
      const before = textOf(await forecast({ ...BEDOK, ...extra }, undefined));
      const result = await forecast({ ...BEDOK, ...extra }, nea.deps);
      expect(nea.getForecast).toHaveBeenCalledTimes(1);
      expect(textOf(result)).toBe(before);
      expect('isError' in result).toBe(false);
    }
  });

  it('a failed forecast rejects at once while the NEA request is still open', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      let failNea: (error: Error) => void = () => undefined;
      const nea = neaFake(() => new Promise((_, reject) => { failNea = reject; }));
      let rejectedWith: unknown;
      void forecast({ ...BEDOK }, nea.deps, { openMeteo: openMeteoDown() }).catch((error: unknown) => {
        rejectedWith = error;
      });
      await settle();
      expect(nea.getForecast).toHaveBeenCalledTimes(1);
      expect(rejectedWith).toBeInstanceOf(ServiceUnavailableError);
      failNea(new Error('late'));
      await settle();
      expect(unhandled).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('a place saved in Singapore needs no country lookup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'weather-mcp-forecast-sg-'));
    try {
      const file = join(dir, 'locations.json');
      const stamp = '2026-12-01T00:00:00.000Z';
      writeFileSync(
        file,
        JSON.stringify({ flat: { name: 'Bedok, Singapore', ...BEDOK, country_code: 'SG', saved_at: stamp, updated_at: stamp } })
      );
      const locationStore = new LocationStore(file);
      const nea = neaFake();
      const before = textOf(await forecast({ location_name: 'flat' }, undefined, { locationStore }));
      const after = textOf(await forecast({ location_name: 'flat' }, nea.deps, { locationStore }));
      expect(after.startsWith('**Location:** ')).toBe(true);
      expect(after).toBe(`${before}\n${sectionFor()}\n`);
      expect(nea.reverseCountry).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('through the MCP dispatch: get_forecast only, never the summary', () => {
  let tempDir: string;
  let client: Client;
  let reads: ReturnType<typeof vi.fn<() => Promise<NeaTwoHourForecast>>>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    clearServiceCaches();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-sg-dispatch-'));
    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('sg');
    vi.spyOn(OpenMeteoService.prototype, 'getForecast').mockImplementation(async () => openMeteoForecast());
    // The automatic heat lines: no hourly data, so no lines.
    vi.spyOn(OpenMeteoService.prototype, 'getThermalStressHours').mockRejectedValue(new Error('not needed'));
    reads = vi.fn(async () => FILE);
    vi.spyOn(NeaTwoHourForecastService.prototype, 'getForecast').mockImplementation(reads);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({ locationStore: new LocationStore(join(tempDir, 'locations.json')) });
    await server.connect(serverTransport);
    client = new Client({ name: 'forecast-singapore-test', version: '0.0.0' });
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

  it('get_forecast shows it; get_weather_summary never asks for it', async () => {
    const summary = await call('get_weather_summary', { ...BEDOK, units: 'imperial', include: ['forecast'] });
    await settle();
    expect(summary).toContain('High 88°F / Low 76°F');
    expect(summary).not.toContain('NEA');
    expect(reads).not.toHaveBeenCalled();
    expect(started).not.toHaveBeenCalled();

    const text = await call('get_forecast', { ...BEDOK, units: 'imperial' });
    expect(text.startsWith('# Weather Forecast (Daily)')).toBe(true);
    expect(text.split('\n')).toContain(HEADING);
    expect(reads).toHaveBeenCalledTimes(1);
  });
});
