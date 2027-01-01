/**
 * The `## Measured in Singapore (NEA)` section of `get_current_conditions`,
 * through `handleGetCurrentConditions` and through the real MCP dispatch (T4 of
 * .devdocs/plan-singapore-station-weather-impl.md).
 *
 * The section is appended once, at the single return, as `\n${section}\n`. So
 * every report must equal the 11-argument report (no NEA service) plus that
 * exact suffix. The remainder is compared, never a substring of the whole
 * report (G96). The NEA source is the 12th argument and Nominatim the 13th.
 *
 * The NEA feeds are T1's captures, parsed by the real pure module, so the clock
 * is pinned to their moment (G67). Only `Date` is faked.
 *
 * The dispatch block proves the injection: only the `get_current_conditions` arm
 * passes the service, and the summary never does (G19, G93). `CACHE_ENABLED`
 * is off because `clearServiceCaches()` clears only NOAA and Open-Meteo (G158).
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as realHop } from 'node:timers/promises';
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { createWeatherServer, clearServiceCaches } from '../../src/server/weatherServer.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import type { SingaporeReadingsSource } from '../../src/handlers/singaporeSection.js';
import type { UnitPreferences } from '../../src/config/units.js';
import { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { NeaSingaporeService } from '../../src/services/neaSingapore.js';
import { LocationStore } from '../../src/services/locationStore.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { AviationWeatherService } from '../../src/services/aviationWeather.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ObservationResponse, StationCollectionResponse } from '../../src/types/noaa.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type { MetarObservation } from '../../src/types/aviationWeather.js';
import type { SavedLocation } from '../../src/types/savedLocations.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';
import { parseNeaStationFeed, parseNeaWbgt, type NeaFeed } from '../../src/utils/singaporeReadings.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** 06:14 on 13 December in Singapore, before sunrise. */
const NOW = Date.parse('2026-12-12T22:14:00Z');

function raw(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/nea-singapore/${name}.json`, import.meta.url), 'utf8')) as unknown;
}

type NeaMethod = keyof SingaporeReadingsSource;
const METHODS: readonly NeaMethod[] = ['getWbgt', 'getRainfall', 'getTemperature', 'getHumidity'];
const FEEDS: Record<NeaMethod, NeaFeed> = {
  getWbgt: parseNeaWbgt(raw('wbgt')),
  getRainfall: parseNeaStationFeed('rainfall', raw('rainfall')),
  getTemperature: parseNeaStationFeed('temperature', raw('temperature')),
  getHumidity: parseNeaStationFeed('humidity', raw('humidity')),
};

const CITY = { latitude: 1.2897, longitude: 103.8501 };
const CHANGI = { latitude: 1.3592, longitude: 103.9894 };
/** Inside the box, with stations in range, in Malaysia. */
const JOHOR_INSIDE = { latitude: 1.4627, longitude: 103.764 };
const DENVER = { latitude: 39.7392, longitude: -104.9903 };

const HEADING = '## Measured in Singapore (NEA)';
const NOTE =
  "*Readings from NEA's own instruments, separate from the main report above. Each line is one station's reading, and NEA may correct it later. NEA measured the WBGT in this section. If the main report also shows an estimated WBGT, it assumes full sun and can differ substantially when the sun is down, low or behind cloud.*";
const LICENCE =
  "*Contains information from the National Environment Agency's WBGT, rainfall, air temperature and relative humidity readings, accessed on 2026-12-13 from data.gov.sg, which is made available under the terms of the Singapore Open Data Licence version 1.0 (https://data.gov.sg/open-data-licence).*";

/** `units: metric` brings the 24-hour clock with it. */
const CITY_METRIC = [
  HEADING,
  '',
  '- **Heat stress (WBGT):** 25.8°C (78.4°F), NEA level: Low. 15-minute average at Upper Pickering Street, 0.5 km (0.3 mi) away, stamped 06:00 (14 minutes ago)',
  '- **Rain:** 0.0 mm. 5-minute total at S234, 0.5 km (0.3 mi) away, stamped 06:00 (14 minutes ago)',
  '- **Temperature:** 26.5°C (79.7°F). At Scotts Road, 2.8 km (1.7 mi) away, 06:03 (11 minutes ago)',
  '- **Humidity:** 100%. At Scotts Road, 2.8 km (1.7 mi) away, 06:03 (11 minutes ago)',
  '',
  NOTE,
  '',
  LICENCE,
].join('\n');
const CITY_IMPERIAL = [
  HEADING,
  '',
  '- **Heat stress (WBGT):** 78.4°F (25.8°C), NEA level: Low. 15-minute average at Upper Pickering Street, 0.3 mi (0.5 km) away, stamped 6:00 AM (14 minutes ago)',
  '- **Rain:** 0.00 in (0.0 mm). 5-minute total at S234, 0.3 mi (0.5 km) away, stamped 6:00 AM (14 minutes ago)',
  '- **Temperature:** 79.7°F (26.5°C). At Scotts Road, 1.7 mi (2.8 km) away, 6:03 AM (11 minutes ago)',
  '- **Humidity:** 100%. At Scotts Road, 1.7 mi (2.8 km) away, 6:03 AM (11 minutes ago)',
  '',
  NOTE,
  '',
  LICENCE,
].join('\n');

const OPEN_METEO_FOOTER =
  '*Data source: Open-Meteo (Global) — model-interpolated values, not station observations*\n';
const METAR_FOOTER =
  '*Data source: NOAA Aviation Weather Center (aviationweather.gov) — METAR station observation*\n';
const NOAA_FOOTER = '*Data source: NOAA National Weather Service*\n';

/** A Singapore model answer in the units the caller asked for. */
function openMeteoResponse(prefs?: UnitPreferences): OpenMeteoForecastResponse {
  const f = prefs?.temperature !== 'C';
  return {
    latitude: 1.25,
    longitude: 103.875,
    generationtime_ms: 0.1,
    utc_offset_seconds: 28800,
    timezone: 'Asia/Singapore',
    timezone_abbreviation: 'GMT+8',
    elevation: 10,
    current_units: { time: 'iso8601', interval: 'seconds', temperature_2m: f ? '°F' : '°C' },
    current: {
      time: '2026-12-13T06:00',
      interval: 900,
      temperature_2m: f ? 80 : 26.7,
      relative_humidity_2m: 90,
      apparent_temperature: f ? 88 : 31.1,
      dew_point_2m: f ? 77 : 25,
      is_day: 0,
      precipitation: 0,
      rain: 0,
      showers: 0,
      snowfall: 0,
      weather_code: 3,
      cloud_cover: 90,
      pressure_msl: 1010,
      wind_speed_10m: 5,
      wind_direction_10m: 340,
      wind_gusts_10m: 8,
    },
    daily: {
      time: ['2026-12-13'],
      temperature_2m_max: [f ? 88 : 31],
      temperature_2m_min: [f ? 76 : 24.5],
    },
  } as unknown as OpenMeteoForecastResponse;
}

/** Changi Airport at 05:54 Singapore time: 28 °C, dew point 26 °C, few clouds, before sunrise. */
function changiMetar(): MetarObservation {
  const iso = new Date(NOW).toISOString();
  return {
    icaoId: 'WSSS',
    name: 'Singapore/Changi Intl',
    lat: 1.368,
    lon: 103.982,
    elev: 5,
    obsTime: (NOW - 20 * 60_000) / 1000,
    reportTime: iso,
    receiptTime: iso,
    rawOb: 'METAR WSSS 122154Z 34003KT 9999 FEW018 28/26 Q1010',
    metarType: 'METAR',
    qcField: 0,
    temp: 28,
    dewp: 26,
    wdir: 340,
    wspd: 3,
    altim: 1010,
    visib: '6+',
    clouds: [{ cover: 'FEW', base: 1800 }],
    fltCat: 'VFR',
  } as MetarObservation;
}

function noaaStations(): StationCollectionResponse {
  return {
    type: 'FeatureCollection',
    features: [
      {
        properties: {
          '@id': 'https://api.weather.gov/stations/KBKF',
          '@type': 'wx:ObservationStation',
          elevation: { unitCode: 'wmoUnit:m', value: 1726 },
          stationIdentifier: 'KBKF',
          name: 'Buckley',
          timeZone: 'America/Denver',
        },
      },
    ],
  } as unknown as StationCollectionResponse;
}

function noaaObservation(): ObservationResponse {
  return {
    properties: {
      '@id': 'https://api.weather.gov/stations/KBKF/observations/x',
      '@type': 'wx:ObservationStation',
      elevation: { unitCode: 'wmoUnit:m', value: 1726 },
      station: 'https://api.weather.gov/stations/KBKF',
      timestamp: new Date(NOW - 30 * 60_000).toISOString(),
      textDescription: 'Clear',
      temperature: { unitCode: 'wmoUnit:degC', value: 5 },
      dewpoint: { unitCode: 'wmoUnit:degC', value: -5 },
      windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 270 },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 10 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: 48 },
    },
  } as unknown as ObservationResponse;
}

// ---------------------------------------------------------------------------
// Fakes and render helpers
// ---------------------------------------------------------------------------

type FakeNea = Record<NeaMethod, Mock<() => Promise<NeaFeed>>>;

/** Each method answers its own file (G167). */
function neaFake(answer: (method: NeaMethod) => Promise<NeaFeed> = async (method) => FEEDS[method]): FakeNea {
  const make = (method: NeaMethod): Mock<() => Promise<NeaFeed>> => vi.fn(() => answer(method));
  return {
    getWbgt: make('getWbgt'),
    getRainfall: make('getRainfall'),
    getTemperature: make('getTemperature'),
    getHumidity: make('getHumidity'),
  };
}

function neaCalls(nea: FakeNea): number[] {
  return METHODS.map((method) => nea[method].mock.calls.length);
}

interface Fakes {
  getCurrentConditions: Mock<
    (latitude: number, longitude: number, prefs?: UnitPreferences) => Promise<OpenMeteoForecastResponse>
  >;
  getMetarsInBoundingBox: Mock<() => Promise<MetarObservation[]>>;
  locationStore: LocationStore;
}

function buildFakes(metars: MetarObservation[] = [changiMetar()]): Fakes {
  return {
    getCurrentConditions: vi.fn(async (_lat: number, _lon: number, prefs?: UnitPreferences) =>
      openMeteoResponse(prefs)
    ),
    getMetarsInBoundingBox: vi.fn(async () => metars),
    locationStore: {} as unknown as LocationStore,
  };
}

type Result = Awaited<ReturnType<typeof handleGetCurrentConditions>>;

/** The arguments the arm passed before this section existed, then whatever `tail` holds. */
function run(
  args: Record<string, unknown>,
  fakes: Fakes,
  ...tail: [] | [nea: FakeNea | undefined, nominatim: NominatimService | undefined]
): Promise<Result> {
  const [nea, nominatim] = tail;
  const noaa = {
    getStations: vi.fn(async () => noaaStations()),
    getLatestObservation: vi.fn(async () => noaaObservation()),
    getGridpointDataByCoordinates: vi.fn(async () => {
      throw new Error('not needed for this fixture');
    }),
  };
  const base = [
    args,
    noaa as unknown as NOAAService,
    {
      getCurrentConditions: fakes.getCurrentConditions,
      getWeatherDescription: (code: number) => `TESTWX-${code}`,
    } as unknown as OpenMeteoService,
    { isAvailable: () => false } as unknown as NCEIService,
    fakes.locationStore,
    {} as unknown as GeocodingService,
    undefined,
    { getMetarsInBoundingBox: fakes.getMetarsInBoundingBox } as unknown as AviationWeatherService,
    undefined,
    undefined,
    undefined,
  ] as const;
  return tail.length === 0
    ? handleGetCurrentConditions(...base)
    : handleGetCurrentConditions(...base, nea as unknown as SingaporeReadingsSource | undefined, nominatim);
}

function textOf(result: Result): string {
  return result.content.map((block) => block.text).join('\n');
}

/** What the 13-argument text adds after the 11-argument text. Throws when that is not an exact prefix. */
function remainder(withSection: string, without: string): string {
  if (!withSection.startsWith(without)) {
    throw new Error(`The report without NEA is not a prefix of:\n${withSection}`);
  }
  return withSection.slice(without.length);
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Let every already-settled promise chain run. No timer is involved. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await realHop();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  for (const level of ['warn', 'info', 'debug', 'error'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Each arm in Singapore
// ---------------------------------------------------------------------------

const ARMS = [
  { name: 'auto (Open-Meteo)', args: {}, footer: OPEN_METEO_FOOTER, fakes: () => buildFakes() },
  { name: 'openmeteo', args: { source: 'openmeteo' }, footer: OPEN_METEO_FOOTER, fakes: () => buildFakes() },
  { name: 'metar, station found', args: { source: 'metar' }, footer: METAR_FOOTER, fakes: () => buildFakes() },
  { name: 'metar, no station', args: { source: 'metar' }, footer: METAR_FOOTER, fakes: () => buildFakes([]) },
];
const UNITS = [
  { units: 'metric', section: CITY_METRIC },
  { units: 'imperial', section: CITY_IMPERIAL },
];

describe.each(ARMS)('the city centre on the $name arm', (arm) => {
  it.each(UNITS)('$units: the report is unchanged and the section follows the footer', async ({ units, section }) => {
    const args = { ...CITY, ...arm.args, units };
    const nea = neaFake();
    const nominatim = nominatimWithMock(async () => 'sg');
    const without = textOf(await run(args, arm.fakes()));
    const withSection = await run(args, arm.fakes(), nea, nominatim.service);

    expect(without.endsWith(arm.footer)).toBe(true);
    expect(remainder(textOf(withSection), without)).toBe(`\n${section}\n`);
    expect(withSection).not.toHaveProperty('isError');
    expect(neaCalls(nea)).toEqual([1, 1, 1, 1]);
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });
});

it('the no-station arm really is the no-station answer', async () => {
  const text = textOf(await run({ ...CITY, source: 'metar' }, buildFakes([])));
  expect(text).toMatch(/ℹ️ \*\*No METAR station within .+ has reported in the last 6 hours\*\*/);
});

describe('the METAR night case at Changi', () => {
  it('the estimate is unchanged, then the measured line, then the note that compares them', async () => {
    const args = { ...CHANGI, source: 'metar', units: 'metric' };
    const without = textOf(await run(args, buildFakes()));
    const text = textOf(await run(args, buildFakes(), neaFake(), nominatimWithMock(async () => 'sg').service));

    const isEstimate = (line: string): boolean => line.startsWith('🥵 **Heat stress');
    const estimate =
      '🥵 **Heat stress (Extreme):** estimated WBGT 33°C — outdoor exertion is dangerous; rest often, hydrate, and seek shade. *Estimated from temperature and humidity assuming full sun, but the sun was down at observation time, so actual heat stress is likely lower than estimated. Thresholds vary with acclimatization.*';
    expect(without.split('\n').filter(isEstimate)).toEqual([estimate]);

    const lines = text.split('\n');
    expect(lines.filter(isEstimate)).toEqual([estimate]);
    const measured = lines.findIndex((line) => line.startsWith('- **Heat stress (WBGT):** '));
    expect(measured).toBeGreaterThan(lines.findIndex(isEstimate));
    expect(lines[measured]).toContain('Upper Changi Road North');
    expect(lines.indexOf(NOTE)).toBeGreaterThan(measured);
    expect(remainder(text, without).startsWith(`\n${HEADING}\n`)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Unchanged output
// ---------------------------------------------------------------------------

describe('no section, and the report is identical', () => {
  it.each([
    { name: 'London', point: { latitude: 51.5074, longitude: -0.1278 }, footer: OPEN_METEO_FOOTER },
    { name: 'Tokyo', point: { latitude: 35.6762, longitude: 139.6503 }, footer: OPEN_METEO_FOOTER },
    { name: 'Denver', point: DENVER, footer: NOAA_FOOTER },
    { name: 'Johor Bahru centre', point: { latitude: 1.4927, longitude: 103.7414 }, footer: OPEN_METEO_FOOTER },
    { name: 'Kuala Lumpur', point: { latitude: 3.139, longitude: 101.6869 }, footer: OPEN_METEO_FOOTER },
  ])('$name: outside the box, zero NEA calls and no lookup, even when the country answers sg', async ({ point, footer }) => {
    const nea = neaFake();
    const nominatim = nominatimWithMock(async () => 'sg');
    const without = await run(point, buildFakes());
    const withServices = await run(point, buildFakes(), nea, nominatim.service);
    expect(textOf(without).endsWith(footer)).toBe(true);
    expect(withServices).toEqual(without);
    expect(neaCalls(nea)).toEqual([0, 0, 0, 0]);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });

  it('a Johor point inside the box answers my', async () => {
    const nea = neaFake();
    const nominatim = nominatimWithMock(async () => 'my');
    expect(await run(JOHOR_INSIDE, buildFakes(), nea, nominatim.service)).toEqual(
      await run(JOHOR_INSIDE, buildFakes())
    );
    expect(neaCalls(nea)).toEqual([1, 1, 1, 1]);
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('all four files fail: no section and no isError', async () => {
    const nea = neaFake(async () => {
      throw new Error('file failed');
    });
    const result = await run(CITY, buildFakes(), nea, nominatimWithMock(async () => 'sg').service);
    expect(result).toEqual(await run(CITY, buildFakes()));
    expect(result).not.toHaveProperty('isError');
    expect(neaCalls(nea)).toEqual([1, 1, 1, 1]);
  });

  it('each trailing argument alone, with no country known, adds nothing', async () => {
    const without = await run(CITY, buildFakes());
    const nominatim = nominatimWithMock(async () => 'sg');
    expect(await run(CITY, buildFakes(), undefined, nominatim.service)).toEqual(without);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(await run(CITY, buildFakes(), neaFake(), undefined)).toEqual(without);
  });
});

// ---------------------------------------------------------------------------
// Refused calls, the error path, saved places, concurrency
// ---------------------------------------------------------------------------

describe('a refused call sends nothing', () => {
  it.each([
    { name: 'source', args: { source: 'nea' }, message: 'Invalid source "nea"' },
    { name: 'temperature_unit', args: { temperature_unit: 'kelvin' }, message: 'Invalid temperature_unit: "kelvin"' },
    { name: 'include_normals', args: { include_normals: 'maybe' }, message: 'include_normals' },
  ])('an invalid $name gives the same error as before', async ({ args, message }) => {
    const rejection = async (pending: Promise<Result>): Promise<Error> => {
      try {
        await pending;
      } catch (error) {
        return error as Error;
      }
      throw new Error('the call was not refused');
    };
    const nea = neaFake();
    const nominatim = nominatimWithMock(async () => 'sg');
    const before = await rejection(run({ ...CITY, ...args }, buildFakes()));
    const after = await rejection(run({ ...CITY, ...args }, buildFakes(), nea, nominatim.service));

    expect(before.message).toContain(message);
    expect(after.message).toBe(before.message);
    expect(after.constructor).toBe(before.constructor);
    await settle();
    expect(neaCalls(nea)).toEqual([0, 0, 0, 0]);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });
});

describe('the section overlaps the observation', () => {
  it('an observation failure rejects at once while the files are parked, and a late rejection is caught', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    const parked = deferred<NeaFeed>();
    try {
      const nea = neaFake(() => parked.promise);
      const fakes = buildFakes();
      const failure = new ServiceUnavailableError('OpenMeteo', 'Open-Meteo API is currently unavailable');
      fakes.getCurrentConditions.mockRejectedValue(failure);

      let rejectedWith: unknown;
      const pending = run(CITY, fakes, nea, nominatimWithMock(async () => 'sg').service).catch((error: unknown) => {
        rejectedWith = error;
      });
      await settle();
      expect(neaCalls(nea)).toEqual([1, 1, 1, 1]);
      expect(rejectedWith).toBe(failure);

      parked.reject(new Error('late'));
      await pending;
      await settle();
      expect(unhandled).toEqual([]);
    } finally {
      // Settles the section on every exit, so its wait timer never outlives the test.
      parked.reject(new Error('late'));
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('the observation and the four files all start before any settles', async () => {
    const observation = deferred<OpenMeteoForecastResponse>();
    const files = new Map(METHODS.map((method) => [method, deferred<NeaFeed>()]));
    const nea = neaFake((method) => files.get(method)!.promise);
    const fakes = buildFakes();
    fakes.getCurrentConditions.mockReturnValue(observation.promise);

    const args = { ...CITY, units: 'metric' };
    const pending = run(args, fakes, nea, nominatimWithMock(async () => 'sg').service);
    await settle();
    expect(fakes.getCurrentConditions).toHaveBeenCalledTimes(1);
    expect(neaCalls(nea)).toEqual([1, 1, 1, 1]);

    for (const method of METHODS) files.get(method)!.resolve(FEEDS[method]);
    observation.resolve(openMeteoResponse({ temperature: 'C' } as UnitPreferences));
    expect(remainder(textOf(await pending), textOf(await run(args, buildFakes())))).toBe(`\n${CITY_METRIC}\n`);
  });
});

it('a saved place with country_code "SG": the location line stays first and no lookup runs', async () => {
  const fakes = (): Fakes => ({
    ...buildFakes(),
    locationStore: {
      get: (alias: string) =>
        alias === 'office'
          ? ({
              name: 'Singapore',
              ...CITY,
              country_code: 'SG',
              saved_at: '2026-01-01T00:00:00.000Z',
              updated_at: '2026-01-01T00:00:00.000Z',
            } as SavedLocation)
          : undefined,
    } as unknown as LocationStore,
  });
  const args = { location_name: 'office', units: 'metric' };
  const nominatim = nominatimWithMock(async () => null);
  const without = textOf(await run(args, fakes()));
  const text = textOf(await run(args, fakes(), neaFake(), nominatim.service));

  expect(text.startsWith('**Location:** office (1.2897, 103.8501)')).toBe(true);
  expect(remainder(text, without)).toBe(`\n${CITY_METRIC}\n`);
  expect(nominatim.reverseCountry).not.toHaveBeenCalled();
});

// ---------------------------------------------------------------------------
// The real dispatch
// ---------------------------------------------------------------------------

describe('dispatch: get_current_conditions passes the service, the summary never does', () => {
  let tempDir: string;
  let client: Client;
  let spies: Record<NeaMethod, ReturnType<typeof vi.spyOn>>;
  let reverseCountry: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    clearServiceCaches();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-singapore-'));
    vi.spyOn(OpenMeteoService.prototype, 'getCurrentConditions').mockImplementation(async (_lat, _lon, prefs) =>
      openMeteoResponse(prefs)
    );
    vi.spyOn(NOAAService.prototype, 'getAlerts').mockResolvedValue({ features: [] } as never);
    reverseCountry = vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('sg');
    const stub = (method: NeaMethod): ReturnType<typeof vi.spyOn> =>
      vi.spyOn(NeaSingaporeService.prototype, method).mockResolvedValue(FEEDS[method]);
    spies = {
      getWbgt: stub('getWbgt'),
      getRainfall: stub('getRainfall'),
      getTemperature: stub('getTemperature'),
      getHumidity: stub('getHumidity'),
    };

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({ locationStore: new LocationStore(join(tempDir, 'locations.json')) });
    await server.connect(serverTransport);
    client = new Client({ name: 'singapore-dispatch-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    clearServiceCaches();
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown>): Promise<string> {
    const result = await client.callTool({ name, arguments: args });
    expect(result).not.toHaveProperty('isError');
    return (result.content as Array<{ type: string; text: string }>).map((block) => block.text).join('\n');
  }

  it('get_current_conditions at Changi renders the section', async () => {
    const text = await call('get_current_conditions', { ...CHANGI });

    expect(text.split(`${OPEN_METEO_FOOTER}\n${HEADING}\n`)).toHaveLength(2);
    expect(text).toContain('Upper Changi Road North');
    for (const method of METHODS) expect(spies[method]).toHaveBeenCalledTimes(1);
    expect(reverseCountry).toHaveBeenCalled();
  });

  it('get_weather_summary at Changi renders current conditions and makes zero NEA calls', async () => {
    const summary = await call('get_weather_summary', { ...CHANGI, include: ['current'] });

    expect(summary).not.toContain('## current (unavailable)');
    expect(summary).toContain(OPEN_METEO_FOOTER.trimEnd());
    expect(summary).not.toContain(HEADING);
    for (const method of METHODS) expect(spies[method]).not.toHaveBeenCalled();
  });
});
