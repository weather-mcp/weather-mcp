/**
 * The SNOTEL snowpack section of `get_current_conditions`, through
 * `handleGetCurrentConditions`, on every path: NOAA, the NOAA → Open-Meteo
 * fallback, Open-Meteo, METAR and the METAR no-station answer.
 *
 * The section is appended once, below the path's footer, as `${section}\n`.
 * So every rendered report must equal the report rendered with no SNOTEL
 * service (the 11th argument absent) plus that exact suffix, and nothing else
 * may move. The section is pinned whole, and placement assertions read the
 * section's own block, never the whole report (G65, G96).
 *
 * Positional slots 7–10 are passed explicitly; the SNOTEL source is the 11th
 * argument (G93).
 *
 * Fakes follow `current-conditions-drought.test.ts` and
 * `critical-alert-current-conditions.test.ts` (copied, not imported). The
 * station list and Copper Mountain's data are the T1 live fixtures, parsed by
 * the real pure module.
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import type { SnowpackSource } from '../../src/handlers/snowpackSection.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { AcisService } from '../../src/services/acis.js';
import type { AviationWeatherService } from '../../src/services/aviationWeather.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { UsdmService } from '../../src/services/usdm.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type {
  AlertCollectionResponse,
  GridpointResponse,
  ObservationResponse,
  StationCollectionResponse,
} from '../../src/types/noaa.js';
import type { BoundingBox, MetarObservation } from '../../src/types/aviationWeather.js';
import type { SavedLocation } from '../../src/types/savedLocations.js';
import { DataNotFoundError, ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import {
  parseSnotelData,
  parseSnotelStations,
  type SnotelSiteData,
  type SnotelStationList,
} from '../../src/utils/snowpack.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), 'utf8'));
}

const STATIONS: SnotelStationList = parseSnotelStations(fixture('snotel-stations-20261129.json'));
const COPPER: SnotelSiteData = parseSnotelData(fixture('snotel-data-415-CO-20261129.json'), '415:CO:SNTL')!;

/** Breckenridge, CO: Copper Mountain (415:CO:SNTL) is the nearest site, about 11.5 km west. */
const BRECK = { latitude: 39.4817, longitude: -106.0384 };
/** Denver: inside the superset box, nearest site about 52 km away. */
const DENVER = { latitude: 39.7392, longitude: -104.9903 };
/** Chicago: outside the superset box. */
const CHICAGO = { latitude: 41.8781, longitude: -87.6298 };

const NOW_MS = Date.UTC(2026, 10, 30, 15);

const FOOT = [
  '*Measured at the SNOTEL site, not at this location; snowpack changes sharply with elevation and exposure.*',
  '*Source: USDA NRCS SNOTEL*',
];

const SECTION_IMPERIAL = [
  '',
  '## Mountain Snowpack (SNOTEL)',
  '',
  '**Copper Mountain SNOTEL** (10,500 ft, 7 mi W) — snow water equivalent 1.2 in on Nov 29, 35% of median (3.4 in) · snow depth 8 in.',
  'Median peak 17.4 in around Apr 26. Median date the snow is gone: around Jun 3.',
  ...FOOT,
].join('\n');

const SECTION_METRIC = [
  '',
  '## Mountain Snowpack (SNOTEL)',
  '',
  '**Copper Mountain SNOTEL** (3,200 m, 11 km W) — snow water equivalent 30 mm on Nov 29, 35% of median (86 mm) · snow depth 20 cm.',
  'Median peak 442 mm around Apr 26. Median date the snow is gone: around Jun 3.',
  ...FOOT,
].join('\n');

const HEADING = '\n## Mountain Snowpack (SNOTEL)\n';

const FOOTERS = {
  noaa: '*Data source: NOAA National Weather Service*\n',
  openMeteo: '*Data source: Open-Meteo (Global) — model-interpolated values, not station observations*\n',
  metar: '*Data source: NOAA Aviation Weather Center (aviationweather.gov) — METAR station observation*\n',
};

/** A sentinel no log line may carry. */
const SENTINEL = 'SNOTEL-SENTINEL-MESSAGE-7f3a';

const BANNER_FIRST_LINE = '🚨 **LIFE-THREATENING WEATHER ALERT IN EFFECT: Tornado Warning**';

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

function buildObservation(): ObservationResponse {
  return {
    properties: {
      '@id': 'https://api.weather.gov/stations/KLXV/observations/x',
      '@type': 'wx:ObservationStation',
      elevation: { unitCode: 'wmoUnit:m', value: 3026 },
      station: 'https://api.weather.gov/stations/KLXV',
      timestamp: new Date(NOW_MS - 30 * 60_000).toISOString(),
      textDescription: 'Clear',
      temperature: { unitCode: 'wmoUnit:degC', value: -2 },
      dewpoint: { unitCode: 'wmoUnit:degC', value: -10 },
      windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 270 },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 10 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 },
    },
  } as unknown as ObservationResponse;
}

function buildStations(): StationCollectionResponse {
  return {
    type: 'FeatureCollection',
    features: [
      {
        properties: {
          '@id': 'https://api.weather.gov/stations/KLXV',
          '@type': 'wx:ObservationStation',
          elevation: { unitCode: 'wmoUnit:m', value: 3026 },
          stationIdentifier: 'KLXV',
          name: 'Leadville Lake County',
          timeZone: 'America/Denver',
        },
      },
    ] as unknown as StationCollectionResponse['features'],
  };
}

function alertCollection(...features: Array<Record<string, unknown>>): AlertCollectionResponse {
  return {
    type: 'FeatureCollection',
    features: features.map((properties) => ({ properties })) as unknown as AlertCollectionResponse['features'],
  };
}

const TORNADO_WARNING = {
  event: 'Tornado Warning',
  severity: 'Extreme',
  urgency: 'Immediate',
  certainty: 'Observed',
  response: 'Shelter',
  senderName: 'NWS Boulder CO',
  expires: '2026-11-30T20:00:00Z',
};

function buildNoaaFake() {
  return {
    getStations: vi.fn<() => Promise<StationCollectionResponse>>().mockResolvedValue(buildStations()),
    getLatestObservation: vi.fn<() => Promise<ObservationResponse>>().mockResolvedValue(buildObservation()),
    getGridpointDataByCoordinates: vi
      .fn<() => Promise<GridpointResponse>>()
      .mockRejectedValue(new Error('not needed for this fixture')),
    getAlerts: vi.fn<() => Promise<AlertCollectionResponse>>().mockResolvedValue(alertCollection()),
  };
}

function buildOpenMeteoResponse(): OpenMeteoForecastResponse {
  return {
    latitude: 39.48,
    longitude: -106.04,
    generationtime_ms: 0.1,
    utc_offset_seconds: -25200,
    timezone: 'America/Denver',
    timezone_abbreviation: 'MST',
    elevation: 2926,
    current_units: { time: 'iso8601', interval: 'seconds', temperature_2m: '°F' },
    current: {
      time: '2026-11-30T08:00',
      interval: 900,
      temperature_2m: 25,
      relative_humidity_2m: 55,
      apparent_temperature: 20,
      dew_point_2m: 12,
      is_day: 1,
      precipitation: 0,
      rain: 0,
      showers: 0,
      snowfall: 0,
      weather_code: 3,
      cloud_cover: 40,
      pressure_msl: 1012,
      wind_speed_10m: 5,
      wind_direction_10m: 200,
      wind_gusts_10m: 8,
    },
    daily: { time: ['2026-11-30'], temperature_2m_max: [32], temperature_2m_min: [10] },
  } as unknown as OpenMeteoForecastResponse;
}

function buildOpenMeteoFake() {
  return {
    getCurrentConditions: vi.fn<() => Promise<OpenMeteoForecastResponse>>().mockResolvedValue(buildOpenMeteoResponse()),
    getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
  };
}

function buildMetarObservation(): MetarObservation {
  const nowIso = new Date(NOW_MS).toISOString();
  return {
    icaoId: 'KLXV',
    name: 'Leadville/Lake County Arpt',
    lat: 39.22,
    lon: -106.32,
    elev: 3026,
    obsTime: Math.round((NOW_MS - 20 * 60_000) / 1000),
    reportTime: nowIso,
    receiptTime: nowIso,
    rawOb: 'METAR KLXV 301440Z 27005KT 10SM FEW250 M02/M10 A3000',
    metarType: 'METAR',
    qcField: 0,
    temp: -2,
    dewp: -10,
    wdir: 270,
    wspd: 5,
    altim: 1015,
    slp: 1016,
    visib: 10,
    clouds: [{ cover: 'FEW', base: 25000 }],
    fltCat: 'VFR',
  } as MetarObservation;
}

function buildAviationFake(stations: MetarObservation[]) {
  return {
    getMetarsInBoundingBox: vi
      .fn<(box: BoundingBox) => Promise<MetarObservation[]>>()
      .mockResolvedValue(stations),
  };
}

interface FakeSnotel {
  getStations: MockInstance<() => Promise<SnotelStationList>>;
  getSiteData: MockInstance<(triplet: string, nowMs?: number) => Promise<SnotelSiteData | undefined>>;
}

function buildSnotelFake(data: SnotelSiteData | undefined = COPPER, list: SnotelStationList = STATIONS): FakeSnotel {
  return {
    getStations: vi.fn<() => Promise<SnotelStationList>>().mockResolvedValue(list),
    getSiteData: vi
      .fn<(triplet: string, nowMs?: number) => Promise<SnotelSiteData | undefined>>()
      .mockResolvedValue(data),
  };
}

interface Fakes {
  noaa: ReturnType<typeof buildNoaaFake>;
  openMeteo: ReturnType<typeof buildOpenMeteoFake>;
  aviation: ReturnType<typeof buildAviationFake>;
  locationStore: LocationStore;
}

function buildFakes(aviation = buildAviationFake([buildMetarObservation()])): Fakes {
  return {
    noaa: buildNoaaFake(),
    openMeteo: buildOpenMeteoFake(),
    aviation,
    locationStore: {} as unknown as LocationStore,
  };
}

function makeLocationStore(locations: Record<string, SavedLocation>): LocationStore {
  return {
    get: (alias: string) => locations[alias.toLowerCase().trim()],
    getAll: () => locations,
  } as unknown as LocationStore;
}

async function render(
  args: Record<string, unknown>,
  fakes: Fakes,
  snotel?: FakeSnotel,
  criticalAlertBanner?: boolean
): Promise<string> {
  const result = await handleGetCurrentConditions(
    args,
    fakes.noaa as unknown as NOAAService,
    fakes.openMeteo as unknown as OpenMeteoService,
    { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService,
    fakes.locationStore,
    {} as unknown as GeocodingService,
    undefined as AcisService | undefined,
    fakes.aviation as unknown as AviationWeatherService,
    criticalAlertBanner,
    undefined as UsdmService | undefined,
    snotel as unknown as SnowpackSource | undefined
  );
  return result.content.map((b) => b.text).join('\n');
}

/** The snowpack block: from its leading blank line to the end of the report. Throws when absent. */
function snowpackSection(text: string): string {
  const start = text.indexOf(HEADING);
  if (start === -1) {
    throw new Error(`No snowpack section in:\n${text}`);
  }
  return text.slice(start);
}

function count(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/** Every string a logger call carried, flattened, for a privacy scan. */
function loggedText(spies: Array<MockInstance>): string {
  return spies
    .flatMap((spy) => spy.mock.calls)
    .map((call) => JSON.stringify(call, (_k, v: unknown) => (v instanceof Error ? `${v.name}: ${v.message}` : v)))
    .join('\n');
}

/** Warn calls whose metadata names SNOTEL. */
function snotelWarns(spy: MockInstance): unknown[][] {
  return spy.mock.calls.filter((call) => (call[1] as { service?: string } | undefined)?.service === 'SNOTEL');
}

let warnSpy: MockInstance;
let infoSpy: MockInstance;
let debugSpy: MockInstance;
let errorSpy: MockInstance;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW_MS);
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
  errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Each arm
// ---------------------------------------------------------------------------

const UNITS = [
  { units: 'imperial', section: SECTION_IMPERIAL },
  { units: 'metric', section: SECTION_METRIC },
] as const;

interface Arm {
  name: string;
  args: Record<string, unknown>;
  footer: string;
  fakes: () => Fakes;
}

function fallbackFakes(): Fakes {
  const fakes = buildFakes();
  fakes.noaa.getStations.mockRejectedValue(new DataNotFoundError('NOAA', 'Unable to provide data for requested point'));
  return fakes;
}

const ARMS: Arm[] = [
  { name: 'NOAA (auto)', args: { ...BRECK }, footer: FOOTERS.noaa, fakes: () => buildFakes() },
  { name: 'NOAA → Open-Meteo fallback', args: { ...BRECK }, footer: FOOTERS.openMeteo, fakes: fallbackFakes },
  { name: 'Open-Meteo', args: { ...BRECK, source: 'openmeteo' }, footer: FOOTERS.openMeteo, fakes: () => buildFakes() },
  { name: 'METAR, station found', args: { ...BRECK, source: 'metar' }, footer: FOOTERS.metar, fakes: () => buildFakes() },
  {
    name: 'METAR, no station',
    args: { ...BRECK, source: 'metar' },
    footer: FOOTERS.metar,
    fakes: () => buildFakes(buildAviationFake([])),
  },
];

describe.each(ARMS)('snowpack section on the $name arm', (arm) => {
  it.each(UNITS)('$units: the report without SNOTEL, then the whole section, below the footer', async ({ units, section }) => {
    const snotel = buildSnotelFake();
    const withSection = await render({ ...arm.args, units }, arm.fakes(), snotel);
    const without = await render({ ...arm.args, units }, arm.fakes());

    expect(snowpackSection(withSection)).toBe(`${section}\n`);
    expect(withSection).toBe(`${without}${section}\n`);
    expect(without.endsWith(arm.footer)).toBe(true);
    expect(without).not.toContain('Mountain Snowpack');
    expect(count(withSection, HEADING)).toBe(1);

    expect(snotel.getStations).toHaveBeenCalledTimes(1);
    expect(snotel.getSiteData).toHaveBeenCalledTimes(1);
    expect(snotel.getSiteData).toHaveBeenCalledWith('415:CO:SNTL', NOW_MS);
  });
});

describe('fallback and no-station arms render what they say they render', () => {
  it('the fallback arm carries the fallback note', async () => {
    const text = await render({ ...BRECK }, fallbackFakes(), buildSnotelFake());
    expect(text).toContain('*NOAA does not cover this location; showing Open-Meteo model data instead.*');
  });

  it('the no-station arm carries the no-station message', async () => {
    const text = await render({ ...BRECK, source: 'metar' }, buildFakes(buildAviationFake([])), buildSnotelFake());
    expect(text).toMatch(/ℹ️ \*\*No METAR station within .+ has reported in the last 6 hours\*\*/);
  });
});

// ---------------------------------------------------------------------------
// Banner and location line stay on top
// ---------------------------------------------------------------------------

describe('placement against the banner and the location line', () => {
  it('banner, then **Location:**, then the report, then the section', async () => {
    const fakes = buildFakes();
    fakes.noaa.getAlerts.mockResolvedValue(alertCollection(TORNADO_WARNING));
    fakes.locationStore = makeLocationStore({
      breck: {
        name: 'Breckenridge, CO',
        latitude: BRECK.latitude,
        longitude: BRECK.longitude,
        country_code: 'US',
        saved_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      } as SavedLocation,
    });

    const text = await render({ location_name: 'breck' }, fakes, buildSnotelFake(), true);

    expect(text.startsWith('🚨')).toBe(true);
    const bannerIdx = text.indexOf(BANNER_FIRST_LINE);
    const locationIdx = text.indexOf('**Location:** breck (39.4817, -106.0384)');
    const headingIdx = text.indexOf('# Current Weather Conditions');
    const footerIdx = text.indexOf(FOOTERS.noaa);
    const sectionIdx = text.indexOf(HEADING);

    expect(bannerIdx).toBe(0);
    expect(locationIdx).toBeGreaterThan(bannerIdx);
    expect(headingIdx).toBeGreaterThan(locationIdx);
    expect(footerIdx).toBeGreaterThan(headingIdx);
    expect(sectionIdx).toBe(footerIdx + FOOTERS.noaa.length);
    expect(snowpackSection(text)).toBe(`${SECTION_IMPERIAL}\n`);
  });
});

// ---------------------------------------------------------------------------
// Gates
// ---------------------------------------------------------------------------

describe('gate contract', () => {
  it('outside the box (Chicago): no station-list request, output equal to the call without SNOTEL', async () => {
    const snotel = buildSnotelFake();
    const withService = await render({ ...CHICAGO }, buildFakes(), snotel);
    const without = await render({ ...CHICAGO }, buildFakes());
    expect(withService).toBe(without);
    expect(snotel.getStations).not.toHaveBeenCalled();
    expect(snotel.getSiteData).not.toHaveBeenCalled();
  });

  it('inside the box with no site within 25 km (Denver): one list read, no data request, equal output, no warn', async () => {
    const snotel = buildSnotelFake();
    const withService = await render({ ...DENVER }, buildFakes(), snotel);
    const without = await render({ ...DENVER }, buildFakes());
    expect(withService).toBe(without);
    expect(snotel.getStations).toHaveBeenCalledTimes(1);
    expect(snotel.getSiteData).not.toHaveBeenCalled();
    expect(snotelWarns(warnSpy)).toEqual([]);
  });

  it('season gate: SWE 0 with a median of 0 renders nothing and warns nothing', async () => {
    const summer: SnotelSiteData = {
      ...COPPER,
      swe: { date: '2026-07-08', value: 0, median: 0 },
    };
    const withService = await render({ ...BRECK }, buildFakes(), buildSnotelFake(summer));
    const without = await render({ ...BRECK }, buildFakes());
    expect(withService).toBe(without);
    expect(snotelWarns(warnSpy)).toEqual([]);
  });

  it('a usable SWE with an unrecognised depth unit renders without depth and warns once', async () => {
    const data: SnotelSiteData = { ...COPPER, depth: undefined, unknownUnit: true };
    const text = await render({ ...BRECK }, buildFakes(), buildSnotelFake(data));
    expect(snowpackSection(text)).toBe(
      `${[
        '',
        '## Mountain Snowpack (SNOTEL)',
        '',
        '**Copper Mountain SNOTEL** (10,500 ft, 7 mi W) — snow water equivalent 1.2 in on Nov 29, 35% of median (3.4 in).',
        'Median peak 17.4 in around Apr 26. Median date the snow is gone: around Jun 3.',
        ...FOOT,
      ].join('\n')}\n`
    );
    expect(snotelWarns(warnSpy)).toEqual([
      ['SNOTEL snow depth unit not recognised; depth omitted', { service: 'SNOTEL', reason: 'unknown-unit' }],
    ]);
  });
});

// ---------------------------------------------------------------------------
// Failures: the report alone, one warn (or none when the service logged it)
// ---------------------------------------------------------------------------

/** A station whose `name` getter throws, so only the formatter fails. */
function listWithThrowingName(): SnotelStationList {
  const copper = STATIONS.stations.find((s) => s.triplet === '415:CO:SNTL')!;
  const poisoned = { ...copper };
  Object.defineProperty(poisoned, 'name', {
    get(): string {
      throw new TypeError(SENTINEL);
    },
  });
  return { ...STATIONS, stations: STATIONS.stations.map((s) => (s === copper ? poisoned : s)) };
}

interface FailureCase {
  name: string;
  snotel: () => FakeSnotel;
  /** The one warn, when the error is not marked. */
  warn: unknown[];
  /** Whether the case can carry a marked error. */
  markable?: (marked: boolean) => FakeSnotel;
}

function rejecting(which: 'getStations' | 'getSiteData', marked: boolean): FakeSnotel {
  const snotel = buildSnotelFake();
  const error = new Error(SENTINEL);
  if (marked) markLogged(error);
  snotel[which].mockRejectedValue(error);
  return snotel;
}

const FAILURES: FailureCase[] = [
  {
    name: 'getStations rejects',
    snotel: () => rejecting('getStations', false),
    warn: ['SNOTEL snowpack unavailable; section omitted', { service: 'SNOTEL', errorClass: 'Error' }],
    markable: (marked) => rejecting('getStations', marked),
  },
  {
    name: 'getSiteData rejects',
    snotel: () => rejecting('getSiteData', false),
    warn: ['SNOTEL snowpack unavailable; section omitted', { service: 'SNOTEL', errorClass: 'Error' }],
    markable: (marked) => rejecting('getSiteData', marked),
  },
  {
    name: 'no data for the site',
    snotel: () => {
      const snotel = buildSnotelFake();
      snotel.getSiteData.mockResolvedValue(undefined);
      return snotel;
    },
    warn: ['SNOTEL snowpack unavailable; section omitted', { service: 'SNOTEL', reason: 'no-data' }],
  },
  {
    name: 'unknown SWE unit',
    snotel: () => buildSnotelFake({ swe: undefined, depth: undefined, medianPeak: undefined, unknownUnit: true }),
    warn: ['SNOTEL snowpack unavailable; section omitted', { service: 'SNOTEL', reason: 'unknown-unit' }],
  },
  {
    name: 'no usable SWE',
    snotel: () => buildSnotelFake({ ...COPPER, swe: undefined }),
    warn: ['SNOTEL snowpack unavailable; section omitted', { service: 'SNOTEL', reason: 'no-swe' }],
  },
  {
    name: 'the formatter throws',
    snotel: () => buildSnotelFake(COPPER, listWithThrowingName()),
    warn: ['SNOTEL snowpack unavailable; section omitted', { service: 'SNOTEL', errorClass: 'TypeError' }],
  },
];

describe.each(FAILURES)('failure: $name', (failure) => {
  it('renders the report alone, with exactly one SNOTEL warn and no identifying text in any log', async () => {
    const withService = await render({ ...BRECK }, buildFakes(), failure.snotel());
    const without = await render({ ...BRECK }, buildFakes());
    expect(withService).toBe(without);
    expect(snotelWarns(warnSpy)).toEqual([failure.warn]);

    const logs = loggedText([warnSpy, infoSpy, debugSpy, errorSpy]);
    for (const needle of [
      '39.4', '39.48', '39.482', '39.4817', '-106.0', '-106.04', '-106.038', '-106.0384', '106.0',
      '415:CO', '415_CO', 'Copper', SENTINEL,
    ]) {
      expect(logs, `logs carry ${needle}`).not.toContain(needle);
    }
  });

  if (failure.markable) {
    const markable = failure.markable;
    it('warns nothing when the service already logged the error', async () => {
      const withService = await render({ ...BRECK }, buildFakes(), markable(true));
      const without = await render({ ...BRECK }, buildFakes());
      expect(withService).toBe(without);
      expect(snotelWarns(warnSpy)).toEqual([]);
    });
  }
});

// ---------------------------------------------------------------------------
// Concurrency and the error path
// ---------------------------------------------------------------------------

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('the section overlaps the observation', () => {
  it('the station list is requested before the observation resolves', async () => {
    const stations = deferred<StationCollectionResponse>();
    const fakes = buildFakes();
    fakes.noaa.getStations.mockReturnValue(stations.promise);
    const snotel = buildSnotelFake();

    const pending = render({ ...BRECK }, fakes, snotel);
    await vi.waitFor(
      () => {
        expect(fakes.noaa.getStations).toHaveBeenCalledTimes(1);
        expect(snotel.getStations).toHaveBeenCalledTimes(1);
      },
      { timeout: 500, interval: 5 }
    );
    stations.resolve(buildStations());
    expect(snowpackSection(await pending)).toBe(`${SECTION_IMPERIAL}\n`);
  });

  it('an observation failure rejects with that error, renders no section, and a late SNOTEL rejection is caught', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const list = deferred<SnotelStationList>();
      const snotel = buildSnotelFake();
      snotel.getStations.mockReturnValue(list.promise);
      const fakes = buildFakes();
      const failure = new ServiceUnavailableError('NOAA', 'NOAA API is currently unavailable');
      fakes.noaa.getStations.mockRejectedValue(failure);

      await expect(render({ ...BRECK }, fakes, snotel)).rejects.toBe(failure);

      list.reject(new Error(SENTINEL));
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
      expect(snotel.getSiteData).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
