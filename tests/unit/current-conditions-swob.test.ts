/**
 * The `## Measured nearby (Environment Canada)` section of `get_current_conditions`, through
 * `handleGetCurrentConditions` and through the real MCP dispatch (T4 of
 * .devdocs/plan-canada-swob-observations-impl.md).
 *
 * The section is appended once, last, at the single return, as `\n${section}\n`. So every report
 * must equal the 13-argument report (no ECCC station service) plus that exact suffix. The
 * remainder is compared, never a substring of the whole report (G96). The station source is the
 * 14th argument.
 *
 * The rows are T1's captures, parsed by the real pure module, so the clock is pinned to their
 * moment (G67). Only `Date` is faked.
 *
 * The section renders for Canada only, so each call carries a `reverseCountry` fake (G257): without
 * one, both sides would print nothing and match.
 *
 * The dispatch block proves the injection: only the `get_current_conditions` arm passes the
 * service, and the summary never does (G19, G93). `CACHE_ENABLED` is off because
 * `clearServiceCaches()` clears only NOAA and Open-Meteo (G158).
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as realHop } from 'node:timers/promises';
import { DateTime } from 'luxon';
import { describe, it, expect, vi, beforeEach, afterEach, type Mock, type MockInstance } from 'vitest';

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
import type { SwobReadingsSource } from '../../src/handlers/swobSection.js';
import type { SnowpackSource } from '../../src/handlers/snowpackSection.js';
import type { UnitPreferences } from '../../src/config/units.js';
import { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { EcccSwobService } from '../../src/services/ecccSwob.js';
import { SnotelService } from '../../src/services/snotel.js';
import { LocationStore } from '../../src/services/locationStore.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { AviationWeatherService } from '../../src/services/aviationWeather.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ObservationResponse, StationCollectionResponse } from '../../src/types/noaa.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type { MetarObservation } from '../../src/types/aviationWeather.js';
import type { SavedLocation } from '../../src/types/savedLocations.js';
import { DataNotFoundError, ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';
import { parseSwobRows, type SwobRow } from '../../src/utils/swobReadings.js';
import { presentZone } from '../../src/utils/zoneRules.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** The capture moment. */
const NOW = Date.parse('2026-12-13T22:46:00Z');

function rowsOf(name: string): SwobRow[] {
  const body = readFileSync(new URL(`../fixtures/eccc-swob/${name}.json`, import.meta.url), 'utf8');
  return parseSwobRows(JSON.parse(body) as unknown);
}
const BANFF_ROWS = rowsOf('banff');
const TORONTO_ROWS = rowsOf('toronto');
const BLAINE_ROWS = rowsOf('blaine');

interface Point {
  latitude: number;
  longitude: number;
}
const BANFF: Point = { latitude: 51.18, longitude: -115.57 };
/** Inside `isInUS`, so `auto` asks NOAA first. */
const TORONTO: Point = { latitude: 43.65, longitude: -79.38 };
/** In the US, with a Canadian station 4 km away. */
const BLAINE: Point = { latitude: 48.99, longitude: -122.75 };

const HEADING = '## Measured nearby (Environment Canada)';
const NOTES = [
  "*One station's automatic reading, separate from the main report above. It can differ from conditions at your point, most of all where the elevation differs.*",
  '',
  '*Data Source: Environment and Climate Change Canada. Contains information licenced under the Data Server End-use Licence of Environment and Climate Change Canada. Licence: https://eccc-msc.github.io/open-data/en/licence/*',
];

/**
 * The station's 22:00Z report in Banff's own zone. Alberta's rules changed in 2026, so an old Node reads the
 * offset in force and prints `GMT-6`, and Node builds disagree about the label (G259). The layout is pinned in
 * `swob-readings.test.ts`, in a zone with fixed rules.
 */
function banffTime(format: string): string {
  return DateTime.fromISO('2026-12-13T22:00:00Z', {
    zone: presentZone('America/Edmonton', NOW, process.versions.tz),
    locale: 'en-US',
  }).toFormat(format);
}

/** `units: metric` brings the 24-hour clock with it. */
const BANFF_METRIC = [
  HEADING,
  '',
  '- **Station:** BANFF CS, 1.9 km (1.2 mi) away, elevation 1,398 m (4,586 ft)',
  `- **Observed:** Dec 13, 2026, ${banffTime('HH:mm ZZZZ')} (46 minutes ago)`,
  '- **Temperature:** -6.0°C (21.2°F)',
  '- **Humidity:** 70%',
  '- **Wind:** 12 km/h from the SW (10-minute average), gusting to 22 km/h',
  '- **Precipitation, last hour:** 0.0 mm',
  '',
  ...NOTES,
].join('\n');
const BANFF_IMPERIAL = [
  HEADING,
  '',
  '- **Station:** BANFF CS, 1.2 mi (1.9 km) away, elevation 4,586 ft (1,398 m)',
  `- **Observed:** Dec 13, 2026, ${banffTime('h:mm a ZZZZ')} (46 minutes ago)`,
  '- **Temperature:** 21.2°F (-6.0°C)',
  '- **Humidity:** 70%',
  '- **Wind:** 7 mph from the SW (10-minute average), gusting to 13 mph',
  '- **Precipitation, last hour:** 0.00 in (0.0 mm)',
  '',
  ...NOTES,
].join('\n');
/** This station has no wind sensor. */
const TORONTO_METRIC = [
  HEADING,
  '',
  '- **Station:** TORONTO CITY, 2.1 km (1.3 mi) away, elevation 114 m (372 ft)',
  '- **Observed:** Dec 13, 2026, 17:00 EST (46 minutes ago)',
  '- **Temperature:** 9.4°C (48.9°F)',
  '- **Humidity:** 79%',
  '- **Precipitation, last hour:** 0.0 mm',
  '',
  ...NOTES,
].join('\n');
const TORONTO_IMPERIAL = [
  HEADING,
  '',
  '- **Station:** TORONTO CITY, 1.3 mi (2.1 km) away, elevation 372 ft (114 m)',
  '- **Observed:** Dec 13, 2026, 5:00 PM EST (46 minutes ago)',
  '- **Temperature:** 48.9°F (9.4°C)',
  '- **Humidity:** 79%',
  '- **Precipitation, last hour:** 0.00 in (0.0 mm)',
  '',
  ...NOTES,
].join('\n');

const OPEN_METEO_FOOTER =
  '*Data source: Open-Meteo (Global) — model-interpolated values, not station observations*\n';
const METAR_FOOTER =
  '*Data source: NOAA Aviation Weather Center (aviationweather.gov) — METAR station observation*\n';
const NOAA_FOOTER = '*Data source: NOAA National Weather Service*\n';

/** A mild model answer in the units the caller asked for. */
function openMeteoResponse(prefs?: UnitPreferences): OpenMeteoForecastResponse {
  const f = prefs?.temperature !== 'C';
  return {
    latitude: 51.2,
    longitude: -115.6,
    generationtime_ms: 0.1,
    utc_offset_seconds: -25200,
    timezone: 'America/Edmonton',
    timezone_abbreviation: 'GMT-7',
    elevation: 1397,
    current_units: { time: 'iso8601', interval: 'seconds', temperature_2m: f ? '°F' : '°C' },
    current: {
      time: '2026-12-13T15:45',
      interval: 900,
      temperature_2m: f ? 27 : -2.8,
      relative_humidity_2m: 66,
      apparent_temperature: f ? 20 : -6.7,
      dew_point_2m: f ? 17 : -8.3,
      is_day: 1,
      precipitation: 0,
      rain: 0,
      showers: 0,
      snowfall: 0,
      weather_code: 3,
      cloud_cover: 90,
      pressure_msl: 1010,
      wind_speed_10m: 5,
      wind_direction_10m: 240,
      wind_gusts_10m: 8,
    },
    daily: {
      time: ['2026-12-13'],
      temperature_2m_max: [f ? 29 : -1.7],
      temperature_2m_min: [f ? 14 : -10],
    },
  } as unknown as OpenMeteoForecastResponse;
}

function banffMetar(): MetarObservation {
  const iso = new Date(NOW).toISOString();
  return {
    icaoId: 'CYBA',
    name: 'Banff Arpt',
    lat: 51.207,
    lon: -115.542,
    elev: 1397,
    obsTime: (NOW - 20 * 60_000) / 1000,
    reportTime: iso,
    receiptTime: iso,
    rawOb: 'METAR CYBA 132226Z 24006KT 15SM BKN060 M04/M09 A2990',
    metarType: 'METAR',
    qcField: 0,
    temp: -4,
    dewp: -9,
    wdir: 240,
    wspd: 6,
    altim: 1012,
    visib: 15,
    clouds: [{ cover: 'BKN', base: 6000 }],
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

type ReadingsMock = Mock<SwobReadingsSource['getReadingsNear']>;
interface FakeSwob {
  getReadingsNear: ReadingsMock;
}

function swobFake(answer: () => Promise<SwobRow[]>): FakeSwob {
  return { getReadingsNear: vi.fn<SwobReadingsSource['getReadingsNear']>(answer) };
}

interface Fakes {
  getStations: Mock<() => Promise<StationCollectionResponse>>;
  getCurrentConditions: Mock<
    (latitude: number, longitude: number, prefs?: UnitPreferences) => Promise<OpenMeteoForecastResponse>
  >;
  getMetarsInBoundingBox: Mock<() => Promise<MetarObservation[]>>;
  locationStore: LocationStore;
  snotel: SnowpackSource | undefined;
}

function buildFakes(overrides: Partial<Fakes> = {}): Fakes {
  return {
    getStations: vi.fn(async () => noaaStations()),
    getCurrentConditions: vi.fn(async (_lat: number, _lon: number, prefs?: UnitPreferences) =>
      openMeteoResponse(prefs)
    ),
    getMetarsInBoundingBox: vi.fn(async () => [banffMetar()]),
    locationStore: {} as unknown as LocationStore,
    snotel: undefined,
    ...overrides,
  };
}

/** NOAA refuses the point, as it does for Toronto. */
function noaaRefusal(): Partial<Fakes> {
  return {
    getStations: vi.fn(async () => {
      throw new DataNotFoundError('NOAA', 'Unable to provide data for requested point');
    }),
  };
}

type Result = Awaited<ReturnType<typeof handleGetCurrentConditions>>;

/** The 13 arguments the arm passed before this section existed, then the station source when `tail` holds one. */
function run(
  args: object,
  fakes: Fakes,
  nominatim: NominatimService,
  ...tail: [] | [swob: FakeSwob]
): Promise<Result> {
  const noaa = {
    getStations: fakes.getStations,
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
    fakes.snotel,
    undefined,
    nominatim,
  ] as const;
  return handleGetCurrentConditions(...base, ...tail);
}

function textOf(result: Result): string {
  return result.content.map((block) => block.text).join('\n');
}

/** What `longer` adds after `shorter`. Throws when `shorter` is not an exact prefix. */
function remainder(longer: string, shorter: string): string {
  if (!longer.startsWith(shorter)) {
    throw new Error(`The report without the section is not a prefix of:\n${longer}`);
  }
  return longer.slice(shorter.length);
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
// Each arm in Canada
// ---------------------------------------------------------------------------

const BANFF_SECTIONS = { metric: BANFF_METRIC, imperial: BANFF_IMPERIAL };
const ARMS = [
  { name: 'Banff, openmeteo', args: { ...BANFF, source: 'openmeteo' }, footer: OPEN_METEO_FOOTER, overrides: () => ({}), rows: BANFF_ROWS, sections: BANFF_SECTIONS, marker: 'TESTWX-3' },
  { name: 'Banff, metar', args: { ...BANFF, source: 'metar' }, footer: METAR_FOOTER, overrides: () => ({}), rows: BANFF_ROWS, sections: BANFF_SECTIONS, marker: 'CYBA' },
  { name: 'Banff, metar with no station', args: { ...BANFF, source: 'metar' }, footer: METAR_FOOTER, overrides: () => ({ getMetarsInBoundingBox: vi.fn(async () => []) }), rows: BANFF_ROWS, sections: BANFF_SECTIONS, marker: 'ℹ️ **No reporting station near this location**' },
  { name: 'Toronto, auto through the NOAA fallback', args: { ...TORONTO }, footer: OPEN_METEO_FOOTER, overrides: noaaRefusal, rows: TORONTO_ROWS, sections: { metric: TORONTO_METRIC, imperial: TORONTO_IMPERIAL }, marker: '*NOAA does not cover this location; showing Open-Meteo model data instead.*' },
];

describe.each(ARMS)('$name', (arm) => {
  it.each(['metric', 'imperial'] as const)('%s: the report is unchanged and the section follows the footer', async (units) => {
    const args = { ...arm.args, units };
    const swob = swobFake(async () => arm.rows);
    const nominatim = nominatimWithMock(async () => 'ca');
    const without = textOf(await run(args, buildFakes(arm.overrides()), nominatim.service));
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    const withSection = await run(args, buildFakes(arm.overrides()), nominatim.service, swob);

    // The heading first: the section is silent by design, so its presence is proven before the comparison.
    expect(textOf(withSection).split('\n').filter((line) => line === HEADING)).toHaveLength(1);
    expect(without).toContain(arm.marker);
    expect(without.endsWith(arm.footer)).toBe(true);
    expect(remainder(textOf(withSection), without)).toBe(`\n${arm.sections[units]}\n`);
    expect(withSection).not.toHaveProperty('isError');
    expect(swob.getReadingsNear.mock.calls).toEqual([[arm.args.latitude, arm.args.longitude]]);
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });
});

it('with a snowpack section at the same point, the order is footer, snowpack, Canadian station', async () => {
  // No SNOTEL site is near Banff. This made-up one lets both sections render together.
  const snotel: SnowpackSource = {
    getStations: async () => ({
      stations: [
        { triplet: '999:MT:SNTL', name: 'Test Pass', stateCode: 'MT', elevationFt: 6000, latitude: 51.2, longitude: -115.6 },
      ],
      trimmed: false,
      skippedRows: 0,
    }),
    getSiteData: async () => ({
      swe: { date: '2026-12-12', value: 4, median: 5 },
      depth: undefined,
      medianPeak: undefined,
      unknownUnit: false,
    }),
  };
  const args = { ...BANFF, units: 'metric' };
  const nominatim = nominatimWithMock(async () => 'ca').service;
  const plain = textOf(await run(args, buildFakes(), nominatim));
  const withSnow = textOf(await run(args, buildFakes({ snotel }), nominatim));
  const withBoth = textOf(await run(args, buildFakes({ snotel }), nominatim, swobFake(async () => BANFF_ROWS)));

  expect(plain.endsWith(OPEN_METEO_FOOTER)).toBe(true);
  expect(remainder(withSnow, plain).startsWith('\n## Mountain Snowpack (SNOTEL)\n')).toBe(true);
  expect(remainder(withBoth, withSnow)).toBe(`\n${BANFF_METRIC}\n`);
});

// ---------------------------------------------------------------------------
// Unchanged output
// ---------------------------------------------------------------------------

describe('no section, and the report is identical', () => {
  it.each([
    { name: 'Denver', point: { latitude: 39.7392, longitude: -104.9903 }, footer: NOAA_FOOTER },
    { name: 'London', point: { latitude: 51.5074, longitude: -0.1278 }, footer: OPEN_METEO_FOOTER },
    { name: 'Tokyo', point: { latitude: 35.6762, longitude: 139.6503 }, footer: OPEN_METEO_FOOTER },
  ])('$name: outside the request box, zero SWOB calls and no lookup, even when the country answers ca', async ({ point, footer }) => {
    const swob = swobFake(async () => BANFF_ROWS);
    const nominatim = nominatimWithMock(async () => 'ca');
    const without = await run(point, buildFakes(), nominatim.service);
    const withService = await run(point, buildFakes(), nominatim.service, swob);
    expect(textOf(without).endsWith(footer)).toBe(true);
    expect(withService).toEqual(without);
    expect(swob.getReadingsNear).not.toHaveBeenCalled();
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'Seattle', point: { latitude: 47.6062, longitude: -122.3321 } },
    { name: 'Detroit', point: { latitude: 42.33, longitude: -83.05 } },
  ])('$name: the empty list, one request and no lookup', async ({ point }) => {
    const swob = swobFake(async () => rowsOf('detroit'));
    const nominatim = nominatimWithMock(async () => 'ca');
    const without = await run(point, buildFakes(), nominatim.service);
    expect(await run(point, buildFakes(), nominatim.service, swob)).toEqual(without);
    expect(textOf(without).endsWith(NOAA_FOOTER)).toBe(true);
    expect(swob.getReadingsNear).toHaveBeenCalledTimes(1);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });

  it('Blaine answers us, although a Canadian station is 4 km away', async () => {
    const swob = swobFake(async () => BLAINE_ROWS);
    const us = nominatimWithMock(async () => 'us');
    const without = await run(BLAINE, buildFakes(), us.service);
    expect(await run(BLAINE, buildFakes(), us.service, swob)).toEqual(without);
    expect(swob.getReadingsNear).toHaveBeenCalledTimes(1);
    expect(us.reverseCountry).toHaveBeenCalledTimes(1);

    // The control: the same rows render when only the country differs.
    const control = textOf(await run(BLAINE, buildFakes(), nominatimWithMock(async () => 'ca').service, swob));
    expect(remainder(control, textOf(without)).startsWith(`\n${HEADING}\n`)).toBe(true);
  });

  it('a failing service at Banff: no section and no isError', async () => {
    const swob = swobFake(async () => {
      throw new Error('request failed');
    });
    const nominatim = nominatimWithMock(async () => 'ca').service;
    const result = await run(BANFF, buildFakes(), nominatim, swob);
    expect(result).toEqual(await run(BANFF, buildFakes(), nominatim));
    expect(result).not.toHaveProperty('isError');
    expect(swob.getReadingsNear).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Refused calls, the error path, saved places, concurrency
// ---------------------------------------------------------------------------

describe('a refused call sends nothing', () => {
  it.each([
    { name: 'source', args: { source: 'eccc' }, message: 'Invalid source "eccc"' },
    { name: 'temperature_unit', args: { temperature_unit: 'kelvin' }, message: 'Invalid temperature_unit: "kelvin"' },
  ])('an invalid $name gives the same error as before', async ({ args, message }) => {
    const rejection = async (pending: Promise<Result>): Promise<Error> => {
      try {
        await pending;
      } catch (error) {
        return error as Error;
      }
      throw new Error('the call was not refused');
    };
    const swob = swobFake(async () => BANFF_ROWS);
    const nominatim = nominatimWithMock(async () => 'ca');
    const before = await rejection(run({ ...BANFF, ...args }, buildFakes(), nominatim.service));
    const after = await rejection(run({ ...BANFF, ...args }, buildFakes(), nominatim.service, swob));

    expect(before.message).toContain(message);
    expect(after.message).toBe(before.message);
    expect(after.constructor).toBe(before.constructor);
    await settle();
    expect(swob.getReadingsNear).not.toHaveBeenCalled();
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });
});

describe('the section overlaps the observation', () => {
  it('an observation failure rejects at once while the stations are parked, and a late rejection is caught', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    const parked = deferred<SwobRow[]>();
    try {
      const swob = swobFake(() => parked.promise);
      const failure = new ServiceUnavailableError('OpenMeteo', 'Open-Meteo API is currently unavailable');
      const fakes = buildFakes();
      fakes.getCurrentConditions.mockRejectedValue(failure);

      let rejectedWith: unknown;
      const pending = run(BANFF, fakes, nominatimWithMock(async () => 'ca').service, swob).catch((error: unknown) => {
        rejectedWith = error;
      });
      await settle();
      expect(swob.getReadingsNear).toHaveBeenCalledTimes(1);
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

  it('the observation and the station request both start before either settles', async () => {
    const observation = deferred<OpenMeteoForecastResponse>();
    const stations = deferred<SwobRow[]>();
    const swob = swobFake(() => stations.promise);
    const nominatim = nominatimWithMock(async () => 'ca').service;
    const fakes = buildFakes();
    fakes.getCurrentConditions.mockReturnValue(observation.promise);

    const args = { ...BANFF, units: 'metric' };
    const pending = run(args, fakes, nominatim, swob);
    await settle();
    expect(fakes.getCurrentConditions).toHaveBeenCalledTimes(1);
    expect(swob.getReadingsNear).toHaveBeenCalledTimes(1);

    stations.resolve(BANFF_ROWS);
    observation.resolve(openMeteoResponse({ temperature: 'C' } as UnitPreferences));
    const without = textOf(await run(args, buildFakes(), nominatim));
    expect(remainder(textOf(await pending), without)).toBe(`\n${BANFF_METRIC}\n`);
  });
});

describe('a saved place carries its country', () => {
  function storeWith(point: Point, countryCode: string): Partial<Fakes> {
    return {
      locationStore: {
        get: (alias: string) =>
          alias === 'cabin'
            ? ({
                name: 'Cabin',
                ...point,
                country_code: countryCode,
                saved_at: '2026-01-01T00:00:00.000Z',
                updated_at: '2026-01-01T00:00:00.000Z',
              } as SavedLocation)
            : undefined,
      } as unknown as LocationStore,
    };
  }
  const args = { location_name: 'cabin', units: 'metric' };

  it('"CA" at Banff: the location line stays first and no lookup runs', async () => {
    const nominatim = nominatimWithMock(async () => null);
    const without = textOf(await run(args, buildFakes(storeWith(BANFF, 'CA')), nominatim.service));
    const text = textOf(
      await run(args, buildFakes(storeWith(BANFF, 'CA')), nominatim.service, swobFake(async () => BANFF_ROWS))
    );
    expect(text.startsWith('**Location:** cabin (51.1800, -115.5700)')).toBe(true);
    expect(remainder(text, without)).toBe(`\n${BANFF_METRIC}\n`);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });

  it('"US" at Blaine: zero SWOB calls and no lookup, even when the lookup would answer ca', async () => {
    const swob = swobFake(async () => BLAINE_ROWS);
    const nominatim = nominatimWithMock(async () => 'ca');
    const without = await run(args, buildFakes(storeWith(BLAINE, 'US')), nominatim.service);
    expect(await run(args, buildFakes(storeWith(BLAINE, 'US')), nominatim.service, swob)).toEqual(without);
    expect(swob.getReadingsNear).not.toHaveBeenCalled();
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// The real dispatch
// ---------------------------------------------------------------------------

describe('dispatch: get_current_conditions passes the service, the summary never does', () => {
  let tempDir: string;
  let client: Client;
  let getReadingsNear: MockInstance<EcccSwobService['getReadingsNear']>;
  let reverseCountry: MockInstance<NominatimService['reverseCountry']>;

  beforeEach(async () => {
    clearServiceCaches();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-swob-'));
    vi.spyOn(OpenMeteoService.prototype, 'getCurrentConditions').mockImplementation(async (_lat, _lon, prefs) =>
      openMeteoResponse(prefs)
    );
    vi.spyOn(NOAAService.prototype, 'getAlerts').mockResolvedValue({ features: [] } as never);
    // Banff is inside the SNOTEL request box, so the arm asks for the site list too.
    vi.spyOn(SnotelService.prototype, 'getStations').mockResolvedValue({
      stations: [],
      trimmed: false,
      skippedRows: 0,
    });
    reverseCountry = vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('ca');
    getReadingsNear = vi.spyOn(EcccSwobService.prototype, 'getReadingsNear').mockResolvedValue(BANFF_ROWS);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({ locationStore: new LocationStore(join(tempDir, 'locations.json')) });
    await server.connect(serverTransport);
    client = new Client({ name: 'swob-dispatch-test', version: '0.0.0' });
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

  it('get_current_conditions at Banff renders the section', async () => {
    const text = await call('get_current_conditions', { ...BANFF, units: 'metric' });

    expect(text.endsWith(`${OPEN_METEO_FOOTER}\n${BANFF_METRIC}\n`)).toBe(true);
    expect(getReadingsNear.mock.calls).toEqual([[BANFF.latitude, BANFF.longitude]]);
    expect(reverseCountry).toHaveBeenCalledTimes(1);
    // Nothing reached the offline guard: every upstream this call starts is stubbed.
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('get_weather_summary at Banff renders current conditions and makes zero SWOB calls', async () => {
    const summary = await call('get_weather_summary', { ...BANFF, include: ['current'] });

    expect(summary).not.toContain('## current (unavailable)');
    expect(summary).toContain(OPEN_METEO_FOOTER.trimEnd());
    expect(summary).not.toContain(HEADING);
    expect(getReadingsNear).not.toHaveBeenCalled();
  });
});
