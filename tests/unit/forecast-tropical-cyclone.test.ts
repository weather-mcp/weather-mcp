/**
 * The tropical cyclone block on `get_forecast` (T7 of
 * .devdocs/plan-tropical-cyclones-impl.md; GD12, design §2).
 *
 * Drives the real `handleGetForecast` with plain fake services (the idiom of
 * tests/unit/forecast-spc-outlook.test.ts and forecast-discussion.test.ts): no HTTP,
 * no mocked axios. The NHC seam is a stub `nhcService` passed as the 11th argument,
 * fed by the real 2024-09-27 capture `tests/fixtures/nhc-current-storms-20240927.json`
 * and the three real cone KMZs it links (`tests/fixtures/nhc-cone-*.kmz`), read
 * through the real `readFirstKmlEntry` and `parseConeKml`.
 *
 * Clock (G67): frozen at NOW = 2024-09-27T12:05:00Z, five minutes after the capture's
 * newest `lastUpdate`, so every record is fresh. The SPC stub's day 1 is a synthetic
 * HIGH square around the point, valid 2024-09-27T12:00Z to 2024-09-28T12:00Z.
 *
 * Point: Knoxville TN (35.96, -83.92) — Helene's centre 213 km away and inside
 * Helene's cone (measured in tests/unit/tropical-cyclone-context.test.ts); inside the
 * SPC domain box; `auto` routes to NOAA. Zone America/New_York.
 *
 * Pins:
 *   - Placement: the 🌀 line sits after the SPC line and before
 *     `## Forecast discussion` on the NOAA, Open-Meteo, `minutely` and
 *     `compare_models` paths (the tail is shared). Lines are parsed out first (G96).
 *   - Byte identity: `nhcService` absent, an empty feed and a rejecting feed each
 *     render exactly the ten-argument call.
 *   - The forecast throwing: the original error propagates; no unhandled rejection.
 *   - The critical-alert banner and the `**Location:**` line stay above everything.
 *   - The dispatch: `get_forecast` renders the line (positive control) and
 *     `get_weather_summary` renders none and makes no NHC call (G19, G93, G126).
 *     `CACHE_ENABLED='false'` (G158): the factory's NhcService is a module singleton.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeEach, afterEach, type Mock, type MockInstance } from 'vitest';

// Pinned before the static imports below evaluate (G61, G26, G158). Only the
// dispatch block reads them; the handler-level blocks pass their own fakes.
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'forecast-tropical-cyclone-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { resolveTropicalCycloneLines } from '../../src/handlers/tropicalCycloneContext.js';
import { createWeatherServer, clearServiceCaches } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { SpcService } from '../../src/services/spc.js';
import { NhcService } from '../../src/services/nhc.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NowcastResult } from '../../src/services/openmeteo.js';
import type {
  OpenMeteoForecastResponse,
  OpenMeteoModelComparisonResponse,
  OpenMeteoNowcastResponse,
} from '../../src/types/openmeteo.js';
import type { AlertCollectionResponse, ForecastPeriod, NwsTextProduct, PointsResponse } from '../../src/types/noaa.js';
import type { SavedLocation } from '../../src/types/savedLocations.js';
import { parseSpcCategoricalOutlook, type SpcDayOutlook } from '../../src/utils/spcOutlook.js';
import { readFirstKmlEntry } from '../../src/utils/kmz.js';
import { parseConeKml, parseCurrentStorms, type ParsedCurrentStorms } from '../../src/utils/tropicalCyclones.js';
import type { Ring } from '../../src/utils/pointInPolygon.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { logger } from '../../src/utils/logger.js';

// ---------------------------------------------------------------------------
// Clock, point and fixtures
// ---------------------------------------------------------------------------

/** 2024-09-27T12:05:00Z: five minutes after the capture's newest lastUpdate. */
const NOW = Date.parse('2024-09-27T12:05:00.000Z');

const KNOXVILLE = { latitude: 35.96, longitude: -83.92 };
const ZONE = 'America/New_York';

const TROPICAL_PREFIX = '🌀 **Tropical cyclone:**';
const CONE_SENTENCE = 'This point is inside its 5-day forecast cone.';
const SPC_PREFIX = '⛈️ **SPC convective outlook:**';
const DISCUSSION_HEADING = '## Forecast discussion';
const BANNER_FIRST_LINE = '🚨 **LIFE-THREATENING WEATHER ALERT IN EFFECT: Tornado Warning**';

function fixture(name: string): Buffer {
  return readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)));
}

function feed(name = 'nhc-current-storms-20240927.json'): ParsedCurrentStorms {
  return parseCurrentStorms(JSON.parse(fixture(name).toString('utf8')));
}

const CONE_FILES: Record<string, string> = {
  'https://www.nhc.noaa.gov/storm_graphics/api/AL092024_016Aadv_CONE.kmz': 'nhc-cone-al092024-016Aadv.kmz',
  'https://www.nhc.noaa.gov/storm_graphics/api/AL102024_006adv_CONE.kmz': 'nhc-cone-al102024-006adv.kmz',
  'https://www.nhc.noaa.gov/storm_graphics/api/EP102024_018Aadv_CONE.kmz': 'nhc-cone-ep102024-018Aadv.kmz',
};

function realCone(url: string): Ring[] {
  const file = CONE_FILES[url];
  if (file === undefined) throw new Error('unexpected cone URL in test');
  return parseConeKml(readFirstKmlEntry(new Uint8Array(fixture(file))));
}

interface NhcStub {
  service: NhcService;
  getActiveStorms: Mock<() => Promise<ParsedCurrentStorms>>;
  getCone: Mock<(url: string) => Promise<Ring[]>>;
}

/** A stub `NhcService`: the real 2024 capture and the real cone files unless overridden. */
function nhcStub(storms: ParsedCurrentStorms = feed()): NhcStub {
  const getActiveStorms = vi.fn(() => Promise.resolve(storms));
  const getCone = vi.fn((url: string) => Promise.resolve(realCone(url)));
  return { service: { getActiveStorms, getCone } as unknown as NhcService, getActiveStorms, getCone };
}

/** A HIGH square around Knoxville, valid from 12:00Z on the capture day. */
function highDay(): SpcDayOutlook {
  return parseSpcCategoricalOutlook({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [[[-86, 34], [-82, 34], [-82, 38], [-86, 38], [-86, 34]]] },
        properties: {
          DN: 8,
          LABEL: 'HIGH',
          VALID_ISO: '2024-09-27T12:00:00+00:00',
          EXPIRE_ISO: '2024-09-28T12:00:00+00:00',
        },
      },
    ],
  });
}

function spcStub(): SpcService {
  return {
    getDayOutlook: vi.fn(async (day: 1 | 2 | 3) => (day === 1 ? highDay() : { features: [] })),
  } as unknown as SpcService;
}

const AFD: NwsTextProduct = {
  id: '0f9a1c2e-3b4d-4e5f-8a6b-7c8d9e0f1a2b',
  issuanceTime: '2024-09-27T11:00:00+00:00',
  productText: '\n000\nFXUS64 KMRX 271100\nAFDMRX\n\nArea Forecast Discussion\n\n.SHORT TERM...\nRain.\n\n$$\n',
};

const TORNADO_WARNING = {
  event: 'Tornado Warning',
  severity: 'Extreme',
  urgency: 'Immediate',
  certainty: 'Observed',
  response: 'Shelter',
  senderName: 'NWS Morristown TN',
  expires: '2024-09-27T16:15:00-04:00',
};

function alertCollection(...features: Array<Record<string, unknown>>): AlertCollectionResponse {
  return {
    type: 'FeatureCollection',
    features: features.map(properties => ({ properties })) as unknown as AlertCollectionResponse['features'],
  };
}

function buildForecastPeriod(): ForecastPeriod {
  return {
    number: 1,
    name: 'Today',
    startTime: '2024-09-27T06:00:00-04:00',
    endTime: '2024-09-27T18:00:00-04:00',
    isDaytime: true,
    temperature: 72,
    temperatureUnit: 'F',
    temperatureTrend: null,
    probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 90 },
    windSpeed: '20 mph',
    windDirection: 'S',
    icon: '',
    shortForecast: 'Rain',
    detailedForecast: 'Rain, heavy at times.',
  } as ForecastPeriod;
}

function buildNoaaForecastResponse() {
  return {
    properties: {
      units: 'us',
      forecastGenerator: 'test',
      generatedAt: '2024-09-27T00:00:00-04:00',
      updateTime: '2024-09-27T00:00:00-04:00',
      validTimes: '2024-09-27T00:00:00-04:00/P7D',
      elevation: { unitCode: 'wmoUnit:m', value: 270 },
      periods: [buildForecastPeriod()],
    },
  };
}

function buildNoaaFake(alerts: AlertCollectionResponse = alertCollection()) {
  return {
    getPointData: vi.fn().mockResolvedValue({
      properties: { gridId: 'MRX', gridX: 50, gridY: 60, cwa: 'MRX', timeZone: ZONE },
    }),
    getForecast: vi.fn().mockResolvedValue(buildNoaaForecastResponse()),
    getHourlyForecast: vi.fn().mockResolvedValue(buildNoaaForecastResponse()),
    getGridpointData: vi.fn().mockRejectedValue(new Error('not needed for this fixture')),
    getGridpointDataByCoordinates: vi.fn().mockRejectedValue(new Error('not needed for this fixture')),
    getAlerts: vi.fn().mockResolvedValue(alerts),
    getLatestTextProduct: vi.fn().mockResolvedValue(AFD),
  };
}

function buildOpenMeteoForecastResponse(): OpenMeteoForecastResponse {
  return {
    latitude: 35.96,
    longitude: -83.92,
    generationtime_ms: 0.1,
    utc_offset_seconds: -14400,
    timezone: ZONE,
    timezone_abbreviation: 'EDT',
    elevation: 270,
    daily: {
      time: ['2024-09-27', '2024-09-28', '2024-09-29'],
      temperature_2m_max: [72, 75, 78],
      temperature_2m_min: [64, 62, 60],
    },
  };
}

function buildComparisonResponse(): OpenMeteoModelComparisonResponse {
  const daily: Record<string, unknown> = { time: ['2024-09-27', '2024-09-28', '2024-09-29'] };
  const highs: Record<string, number[]> = {
    gfs_seamless: [72, 75, 78],
    ecmwf_ifs025: [71, 74, 77],
    icon_seamless: [73, 75, 79],
    gem_seamless: [72, 76, 78],
    ukmo_seamless: [72, 75, 77],
    best_match: [72, 75, 78],
  };
  for (const [model, series] of Object.entries(highs)) {
    daily[`temperature_2m_max_${model}`] = series;
    daily[`temperature_2m_min_${model}`] = series.map(h => h - 10);
    daily[`precipitation_sum_${model}`] = series.map(() => 1);
    daily[`precipitation_probability_max_${model}`] = series.map(() => 80);
    daily[`wind_speed_10m_max_${model}`] = series.map(() => 20);
    daily[`weather_code_${model}`] = series.map(() => 63);
  }
  return {
    latitude: 35.96,
    longitude: -83.92,
    elevation: 270,
    timezone: ZONE,
    timezone_abbreviation: 'EDT',
    utc_offset_seconds: -14400,
    daily: daily as OpenMeteoModelComparisonResponse['daily'],
  };
}

/** 12:05Z = 08:05 EDT, inside the 08:00 local quarter. */
function buildNowcast(): NowcastResult {
  const response: OpenMeteoNowcastResponse = {
    latitude: 35.96,
    longitude: -83.92,
    utc_offset_seconds: -14400,
    timezone: ZONE,
    timezone_abbreviation: 'GMT-4',
    minutely_15: {
      time: [
        '2024-09-27T08:00', '2024-09-27T08:15', '2024-09-27T08:30', '2024-09-27T08:45',
        '2024-09-27T09:00', '2024-09-27T09:15', '2024-09-27T09:30', '2024-09-27T09:45',
      ],
      precipitation: [0.5, 0.8, 1.0, 1.2, 1.0, 0.8, 0.6, 0.5],
      precipitation_probability: [90, 90, 95, 95, 90, 90, 85, 85],
    },
  };
  return { status: 'covered', model: 'gfs_hrrr', response };
}

function buildOpenMeteoFake() {
  return {
    getForecast: vi.fn().mockResolvedValue(buildOpenMeteoForecastResponse()),
    getModelComparison: vi.fn().mockResolvedValue(buildComparisonResponse()),
    getNowcast: vi.fn().mockResolvedValue(buildNowcast()),
    getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
  };
}

function makeLocationStore(locations: Record<string, SavedLocation> = {}): LocationStore {
  return {
    get: (alias: string) => locations[alias.toLowerCase().trim()],
    getAll: () => locations,
  } as unknown as LocationStore;
}

const NCEI = { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService;

interface Fakes {
  noaa: ReturnType<typeof buildNoaaFake>;
  openMeteo: ReturnType<typeof buildOpenMeteoFake>;
  locationStore: LocationStore;
  banner?: boolean;
}

function buildFakes(overrides: Partial<Fakes> = {}): Fakes {
  return { noaa: buildNoaaFake(), openMeteo: buildOpenMeteoFake(), locationStore: makeLocationStore(), ...overrides };
}

/**
 * `nhc` omitted → a ten-argument call (SPC present), exactly as the dispatch made it
 * before this task. `nhc` given → the 11th argument.
 */
function callForecast(
  args: Record<string, unknown>,
  fakes: Fakes,
  spc: SpcService,
  nhc?: NhcService
): ReturnType<typeof handleGetForecast> {
  const fixed = [
    args,
    fakes.noaa as unknown as NOAAService,
    fakes.openMeteo as unknown as OpenMeteoService,
    fakes.locationStore,
    {} as unknown as GeocodingService,
    NCEI,
    undefined, // acisService
    fakes.banner, // criticalAlertBanner
    undefined, // metnoService
    spc,
  ] as const;
  return nhc === undefined ? handleGetForecast(...fixed) : handleGetForecast(...fixed, nhc);
}

function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content.map(b => b.text).join('\n');
}

/** The block exactly as the context module renders it at this point and clock. */
async function expectedBlock(stub: NhcStub): Promise<string> {
  return resolveTropicalCycloneLines(stub.service, KNOXVILLE.latitude, KNOXVILLE.longitude, ZONE, '12h', NOW);
}

/**
 * The 🌀 lines parsed out of a report, each checked against the whole line shape
 * (G96) before anything else is asserted.
 */
function tropicalLines(text: string): string[] {
  const lines = text.split('\n').filter(line => line.startsWith(TROPICAL_PREFIX));
  for (const line of lines) {
    if (!/^🌀 \*\*Tropical cyclone:\*\* [^\n]+ NHC advisory [^\n]+\.$/.test(line)) {
      throw new Error(`tropical line did not parse: ${JSON.stringify(line)}`);
    }
  }
  return lines;
}

// ---------------------------------------------------------------------------

describe('handleGetForecast — the tropical cyclone block (T7)', () => {
  let warnSpy: MockInstance<typeof logger.warn>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('placement: after the SPC line, before the discussion, on every path', () => {
    const paths: Array<[string, Record<string, unknown>, string]> = [
      ['NOAA', { source: 'noaa' }, '# Weather Forecast (Daily)'],
      ['Open-Meteo', { source: 'openmeteo' }, '# Weather Forecast'],
      ['minutely', { granularity: 'minutely' }, '# 15-Minute Precipitation Nowcast'],
      ['compare_models', { compare_models: true, days: 3 }, '# Weather Forecast (Model Comparison)'],
    ];

    it.each(paths)('%s', async (_label, pathArgs, heading) => {
      const args = { ...KNOXVILLE, include_discussion: true, ...pathArgs };
      const stub = nhcStub();
      const block = await expectedBlock(stub);
      // The fixture discriminates: exactly Helene, with the cone sentence.
      expect(tropicalLines(block)).toHaveLength(1);
      expect(block).toMatch(/^🌀 \*\*Tropical cyclone:\*\* Tropical Storm Helene \(TS\) — /);
      expect(block).toContain(CONE_SENTENCE);

      const ten = textOf(await callForecast(args, buildFakes(), spcStub()));
      const text = textOf(await callForecast(args, buildFakes(), spcStub(), nhcStub().service));

      // The path really rendered (not a failed-section note).
      expect(text).toContain(heading);

      const lines = tropicalLines(text);
      expect(lines).toEqual([block.slice(0, -1)]);

      const spcAt = text.indexOf(SPC_PREFIX);
      const tropicalAt = text.indexOf(TROPICAL_PREFIX);
      const discussionAt = text.indexOf(DISCUSSION_HEADING);
      expect(spcAt).toBeGreaterThan(0);
      expect(discussionAt).toBeGreaterThan(0);
      expect(spcAt).toBeLessThan(tropicalAt);
      expect(tropicalAt).toBeLessThan(discussionAt);

      // Exactly '\n' + the block inserted right after the (one) SPC line, where the
      // discussion's own text began; everything else is the ten-argument output
      // unchanged.
      expect(ten.split('\n').filter(line => line.startsWith(SPC_PREFIX))).toHaveLength(1);
      const spcEnd = ten.indexOf('\n', ten.indexOf(SPC_PREFIX)) + 1;
      expect(ten.indexOf(DISCUSSION_HEADING)).toBeGreaterThan(spcEnd - 1);
      expect(text).toBe(ten.slice(0, spcEnd) + '\n' + block + ten.slice(spcEnd));
    });

    it('without a discussion the block ends the report, still after the SPC line', async () => {
      const args = { ...KNOXVILLE, source: 'openmeteo' };
      const stub = nhcStub();
      const block = await expectedBlock(stub);

      const ten = textOf(await callForecast(args, buildFakes(), spcStub()));
      const text = textOf(await callForecast(args, buildFakes(), spcStub(), stub.service));

      expect(ten).toContain(SPC_PREFIX);
      expect(text).toBe(ten + '\n' + block);
    });
  });

  describe('byte identity with the ten-argument call', () => {
    const variants: Array<[string, () => NhcService | undefined]> = [
      ['nhcService absent (explicit undefined 11th argument)', () => undefined],
      ['an empty feed', () => nhcStub(feed('nhc-current-storms-empty.json')).service],
      [
        'a rejecting feed',
        () => {
          const s = nhcStub();
          s.getActiveStorms.mockImplementation(() => Promise.reject(new Error('NHC storm feed is not available')));
          return s.service;
        },
      ],
    ];

    it.each(variants)('%s', async (_label, make) => {
      for (const pathArgs of [{ source: 'noaa', include_discussion: true }, { source: 'openmeteo' }]) {
        const args = { ...KNOXVILLE, ...pathArgs };
        const ten = textOf(await callForecast(args, buildFakes(), spcStub()));
        const eleven = textOf(
          await handleGetForecast(
            args,
            buildNoaaFake() as unknown as NOAAService,
            buildOpenMeteoFake() as unknown as OpenMeteoService,
            makeLocationStore(),
            {} as unknown as GeocodingService,
            NCEI,
            undefined,
            undefined,
            undefined,
            spcStub(),
            make()
          )
        );
        expect(ten).toContain(SPC_PREFIX);
        expect(eleven).toBe(ten);
        expect(eleven).not.toContain(TROPICAL_PREFIX);
      }
    });

    it('the rejecting feed logs its one warn; the empty feed and the absent service log none', async () => {
      const args = { ...KNOXVILLE, source: 'openmeteo' };
      const nhcWarns = () => warnSpy.mock.calls.filter(call => String(call[0]).startsWith('NHC '));

      await callForecast(args, buildFakes(), spcStub());
      await callForecast(args, buildFakes(), spcStub(), nhcStub(feed('nhc-current-storms-empty.json')).service);
      expect(nhcWarns()).toHaveLength(0);

      const failing = nhcStub();
      failing.getActiveStorms.mockImplementation(() => Promise.reject(new Error('NHC storm feed is not available')));
      await callForecast(args, buildFakes(), spcStub(), failing.service);
      expect(nhcWarns().map(call => call[0])).toEqual([
        'NHC storm feed lookup failed; omitting tropical cyclone context',
      ]);
    });
  });

  describe('the forecast throwing', () => {
    it('propagates the original error and leaves no unhandled rejection', async () => {
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => {
        unhandled.push(reason);
      };
      process.on('unhandledRejection', onUnhandled);
      try {
        const failure = new Error('forecast failed');
        const fakes = buildFakes();
        fakes.openMeteo.getForecast.mockRejectedValue(failure);

        // Both of the block's legs reject too, after the forecast has failed.
        const stub = nhcStub();
        stub.getActiveStorms.mockImplementation(
          () => new Promise((_resolve, reject) => setTimeout(() => reject(new Error('late feed failure')), 5))
        );

        await expect(
          callForecast({ ...KNOXVILLE, source: 'openmeteo' }, fakes, spcStub(), stub.service)
        ).rejects.toBe(failure);

        // Let the dropped block settle, then a macrotask for the rejection tracker.
        await new Promise(resolve => setTimeout(resolve, 20));
        await new Promise(resolve => setImmediate(resolve));
        expect(stub.getActiveStorms).toHaveBeenCalledTimes(1);
        expect(unhandled).toEqual([]);
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }
    });
  });

  describe('the banner and the location line stay above everything', () => {
    it('banner, then **Location:**, then the forecast, SPC, the block, the discussion', async () => {
      const saved: SavedLocation = {
        name: 'Knoxville, Tennessee',
        latitude: KNOXVILLE.latitude,
        longitude: KNOXVILLE.longitude,
        country_code: 'US',
        saved_at: '2024-01-01T00:00:00.000Z',
        updated_at: '2024-01-01T00:00:00.000Z',
      } as SavedLocation;
      const fakes = buildFakes({
        noaa: buildNoaaFake(alertCollection(TORNADO_WARNING)),
        locationStore: makeLocationStore({ home: saved }),
        banner: true,
      });

      const text = textOf(
        await callForecast(
          { location_name: 'home', source: 'noaa', include_discussion: true },
          fakes,
          spcStub(),
          nhcStub().service
        )
      );

      const bannerAt = text.indexOf(BANNER_FIRST_LINE);
      const locationAt = text.indexOf('**Location:**');
      const headingAt = text.indexOf('# Weather Forecast (Daily)');
      const spcAt = text.indexOf(SPC_PREFIX);
      const tropicalAt = text.indexOf(TROPICAL_PREFIX);
      const discussionAt = text.indexOf(DISCUSSION_HEADING);

      expect(bannerAt).toBe(0);
      expect(tropicalLines(text)).toHaveLength(1);
      expect([bannerAt, locationAt, headingAt, spcAt, tropicalAt, discussionAt].every(i => i >= 0)).toBe(true);
      expect(bannerAt).toBeLessThan(locationAt);
      expect(locationAt).toBeLessThan(headingAt);
      expect(headingAt).toBeLessThan(spcAt);
      expect(spcAt).toBeLessThan(tropicalAt);
      expect(tropicalAt).toBeLessThan(discussionAt);
    });
  });
});

// ---------------------------------------------------------------------------
// The dispatch: get_forecast passes the service, the summary never does.
// ---------------------------------------------------------------------------

describe('tropical cyclone block: get_forecast only, never the summary (dispatch)', () => {
  let tempDir: string;
  let client: Client;
  let stormsSpy: MockInstance<NhcService['getActiveStorms']>;
  let coneSpy: MockInstance<NhcService['getCone']>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    clearServiceCaches();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-tropical-forecast-'));

    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('us');
    // The critical-alert banner's one fetch: no alerts, so no banner.
    vi.spyOn(NOAAService.prototype, 'getAlerts').mockResolvedValue(alertCollection() as never);
    vi.spyOn(OpenMeteoService.prototype, 'getForecast').mockResolvedValue(buildOpenMeteoForecastResponse());
    vi.spyOn(NOAAService.prototype, 'getPointData').mockResolvedValue({
      properties: { gridId: 'MRX', gridX: 50, gridY: 60, cwa: 'MRX', timeZone: ZONE },
    } as unknown as PointsResponse);
    vi.spyOn(SpcService.prototype, 'getDayOutlook').mockResolvedValue({ features: [] });
    stormsSpy = vi.spyOn(NhcService.prototype, 'getActiveStorms').mockResolvedValue(feed());
    coneSpy = vi.spyOn(NhcService.prototype, 'getCone').mockImplementation(async (url: string) => realCone(url));

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({
      locationStore: new LocationStore(join(tempDir, 'locations.json')),
    });
    await server.connect(serverTransport);
    client = new Client({ name: 'forecast-tropical-cyclone-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
    clearServiceCaches();
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown>): Promise<string> {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as Array<{ type: string; text: string }>;
    return content.map(block => block.text).join('\n');
  }

  it('get_forecast renders the line (positive control: the stub is live)', async () => {
    const text = await call('get_forecast', { ...KNOXVILLE, source: 'openmeteo', days: 1 });

    expect(stormsSpy).toHaveBeenCalledTimes(1);
    const lines = tropicalLines(text);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^🌀 \*\*Tropical cyclone:\*\* Tropical Storm Helene \(TS\) — /);
    expect(lines[0]).toContain(CONE_SENTENCE);
  });

  it('get_weather_summary renders no 🌀 line and makes no NHC call', async () => {
    const forecastText = await call('get_forecast', { ...KNOXVILLE, source: 'openmeteo', days: 1 });
    expect(tropicalLines(forecastText)).toHaveLength(1);
    const stormsBefore = stormsSpy.mock.calls.length;
    const conesBefore = coneSpy.mock.calls.length;
    expect(stormsBefore).toBe(1);

    const summary = await call('get_weather_summary', {
      ...KNOXVILLE,
      source: 'openmeteo',
      days: 1,
      include: ['forecast'],
    });

    // The forecast section did render (so absence is not a failed section).
    expect(summary).toContain('# Weather Summary');
    expect(summary).toContain('High 72°F / Low 64°F');
    expect(summary).not.toContain('## forecast (unavailable)');

    expect(tropicalLines(summary)).toEqual([]);
    expect(summary).not.toContain('🌀');
    expect(stormsSpy.mock.calls.length).toBe(stormsBefore);
    expect(coneSpy.mock.calls.length).toBe(conesBefore);
  });
});
