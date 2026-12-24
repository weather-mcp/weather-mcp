import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  logger,
  LogLevel,
  isPiiLoggingEnabled,
  describeErrorForLogging,
  redactCoordinatesForLogging
} from '../../src/utils/logger.js';
import { DataNotFoundError, ServiceUnavailableError, InvalidLocationError } from '../../src/errors/ApiError.js';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { AxiosInstance } from 'axios';
import { LocationStore } from '../../src/services/locationStore.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { GeocodingService } from '../../src/services/geocoding.js';
import { GeocodingNotFoundError, GeocodingServiceUnavailableError } from '../../src/services/geocoding.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { RainViewerService } from '../../src/services/rainviewer.js';
import { NIFCService } from '../../src/services/nifc.js';
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { OpenMeteoService as OpenMeteoServiceImpl } from '../../src/services/openmeteo.js';
import { NOAAService as NOAAServiceImpl } from '../../src/services/noaa.js';
import { stubAdapter } from '../helpers/stubAdapter.js';
import { LocationStoreUnreadableError } from '../../src/services/locationStore.js';
import { readFileSync, writeFileSync } from 'fs';
import { IMPERIAL_PREFERENCES } from '../../src/config/units.js';
import { clampBoundingBox } from '../../src/services/aviationWeather.js';
import { getClimateNormals } from '../../src/utils/normals.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { MetnoService } from '../../src/services/metno.js';

// Pinned before the factory import evaluates, as in
// tests/unit/weather-server-factory.test.ts:56-62: toolConfig is built from
// ENABLED_TOOLS at import time (G26), and the analytics singleton reads the
// analytics environment at module load — ANALYTICS_ENABLED='false' keeps the
// import off ~/.weather-mcp, with ANALYTICS_SALT as a second guard.
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'log-privacy-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

// Import only the factory, never src/index.ts (G61).
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { resolveCountryCode, clearCityGeocodeCache } from '../../src/utils/locationResolver.js';

// One distinct sentinel per field, so a hit names its channel (G62).
const ALIAS = 'zqalias7731';
const NAME = 'Zqname Lane 7731';
const NOTES = 'zqnotes7731';
const ALT = 'zqalt7731';
const DESC = 'zqdesc7731';
const QUERY = 'Zqquery Street 7731';

// Coordinate sentinels (G36), away from any .xx5 rounding seam.
const SEATTLE = { latitude: 47.618273, longitude: -122.351946 };
// Inside the US routing box, so auto-routes to NOAA (forecast-fallback.test.ts:30-33).
const TORONTO = { latitude: 43.653217, longitude: -79.383241 };
// Outside every US routing box, so auto routes to Open-Meteo.
const TOKYO = { latitude: 35.676213, longitude: 139.650312 };

// Fakes copied from tests/unit/forecast-fallback.test.ts:30-80 (forecast),
// tests/unit/current-conditions-global.test.ts:105-160 (current) and
// tests/unit/historical-routing.test.ts:44-92 (historical). Those files are
// locks and are not edited.
const noaaRejection = () =>
  new DataNotFoundError('NOAA', 'Unable to provide data for requested point');

const forecastFakes = () => {
  const noaa = { getPointData: vi.fn().mockRejectedValue(noaaRejection()) };
  const openMeteo = {
    getForecast: vi.fn().mockResolvedValue({
      latitude: 43.65,
      longitude: -79.38,
      generationtime_ms: 0.1,
      utc_offset_seconds: -18000,
      timezone: 'America/Toronto',
      timezone_abbreviation: 'EST',
      elevation: 76,
      daily: {
        time: ['2024-01-01', '2024-01-02'],
        temperature_2m_max: [32, 30],
        temperature_2m_min: [20, 18]
      }
    }),
    getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`)
  };
  return { noaa, openMeteo };
};

const currentFakes = () => {
  const noaa = { getStations: vi.fn().mockRejectedValue(noaaRejection()) };
  const openMeteo = {
    getCurrentConditions: vi.fn().mockResolvedValue({
      latitude: 43.65,
      longitude: -79.38,
      generationtime_ms: 0.1,
      utc_offset_seconds: 0,
      timezone: 'America/Toronto',
      timezone_abbreviation: 'EST',
      elevation: 76,
      current_units: { time: 'iso8601', interval: 'seconds', temperature_2m: '°F' },
      current: {
        time: '2024-01-01T12:00',
        interval: 900,
        temperature_2m: 60,
        relative_humidity_2m: 55,
        apparent_temperature: 60,
        dew_point_2m: 50,
        is_day: 1,
        precipitation: 0,
        weather_code: 3,
        cloud_cover: 40,
        pressure_msl: 1012,
        wind_speed_10m: 10,
        wind_direction_10m: 200,
        wind_gusts_10m: 10
      },
      daily: { time: ['2024-01-01'], temperature_2m_max: [65], temperature_2m_min: [55] }
    }),
    getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`)
  };
  return { noaa, openMeteo, ncei: { isAvailable: vi.fn().mockReturnValue(false) } };
};

const historicalFakes = () => {
  const noaa = { getHistoricalObservations: vi.fn().mockRejectedValue(noaaRejection()) };
  const openMeteo = {
    getHistoricalWeather: vi.fn().mockResolvedValue({
      latitude: 43.65,
      longitude: -79.38,
      generationtime_ms: 0.1,
      utc_offset_seconds: 0,
      timezone: 'Etc/UTC',
      timezone_abbreviation: 'UTC',
      elevation: 11,
      hourly: { time: ['2026-07-14T00:00'], temperature_2m: [15] }
    }),
    getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`)
  };
  return { noaa, openMeteo };
};

const recentDate = (daysAgo: number): string =>
  new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

// Coordinate-only args: the store and geocoder are never touched.
const noStore = {} as unknown as LocationStore;
const noGeocoder = {} as unknown as GeocodingService;


/** A 6-dp coordinate pair inside an NWS-style rejection message (G62 sentinel, not vocabulary). */
const MARINE_UPSTREAM = 'Zqmarine 7731 at 43.012873,-86.004129';
/** Inside the Great Lakes box, so the marine handler tries NOAA first. */
const LAKE_MICHIGAN_MARINE = { latitude: 43.012873, longitude: -86.004129 };

/** NOAA marine fails with upstream text; the handler falls back to Open-Meteo and logs the fallback. */
async function driveMarineFallback(noaaError: Error = new InvalidLocationError('NOAA', MARINE_UPSTREAM)): Promise<ReturnType<typeof vi.fn>> {
  const noaa = {
    getStations: vi.fn().mockRejectedValue(new Error('no station coverage')),
    getGridpointDataByCoordinates: vi.fn().mockRejectedValue(noaaError),
  };
  const getMarine = vi.fn().mockResolvedValue({
    latitude: 43.0,
    longitude: -86.0,
    generationtime_ms: 0.5,
    utc_offset_seconds: 0,
    timezone: 'America/Detroit',
    timezone_abbreviation: 'EST',
    elevation: 0,
    current_units: { time: 'iso8601', wave_height: 'm' },
    current: { time: '2026-07-16T11:00', interval: 3600, wave_height: 1.2, wave_direction: 200, wave_period: 9.0 },
    daily_units: { time: 'iso8601', wave_height_max: 'm' },
    daily: {
      time: ['2026-07-16'],
      wave_height_max: [1.2],
      wave_direction_dominant: [200],
      wave_period_max: [9],
      swell_wave_height_max: [0],
      swell_wave_direction_dominant: [190],
    },
  });
  await handleGetMarineConditions(LAKE_MICHIGAN_MARINE, noaa as never, { getMarine } as never, {} as never, {} as never);
  return getMarine;
}

/** A sentinel CDO error text, with a 6-dp coordinate pair and a marker standing in for a keyed URL. */
const NCEI_UPSTREAM = 'Zqncei 4417 at 39.739236,-104.990251 tk-ncei-hyg-7731';

/** NCEI rejects with `error`; getClimateNormals logs the fallback and answers from Open-Meteo. */
async function driveNceiFallback(error: Error): Promise<void> {
  const ncei = {
    isAvailable: () => true,
    getClimateNormals: vi.fn().mockRejectedValue(error),
  } as unknown as NCEIService;
  const openMeteo = {
    getHistoricalWeather: vi.fn().mockResolvedValue({
      latitude: 39.74,
      longitude: -104.99,
      generationtime_ms: 0.5,
      utc_offset_seconds: 0,
      timezone: 'America/Denver',
      timezone_abbreviation: 'MST',
      elevation: 1600,
      daily_units: { time: 'iso8601' },
      daily: { time: [], temperature_2m_max: [], temperature_2m_min: [], precipitation_sum: [] },
    }),
  } as unknown as OpenMeteoService;
  await getClimateNormals(openMeteo, ncei, 39.739236, -104.990251, 7, 4).catch(() => undefined);
}

describe('log-privacy helpers', () => {
  let savedLevel: LogLevel;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    savedLevel = logger.getLevel();
    logger.setLevel(LogLevel.DEBUG);
    vi.stubEnv('LOG_PII', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    logger.setLevel(savedLevel);
    errorSpy.mockRestore();
  });

  const typed = () =>
    Object.assign(new Error('zqquery Street 7731 not found'), { code: 'ENOENT' });

  describe('isPiiLoggingEnabled', () => {
    it('is false when unset', () => {
      vi.unstubAllEnvs();
      delete process.env.LOG_PII;
      expect(isPiiLoggingEnabled()).toBe(false);
    });

    it.each(['1', 'TRUE', ''])('is false for %j', (value) => {
      vi.stubEnv('LOG_PII', value);
      expect(isPiiLoggingEnabled()).toBe(false);
    });

    it("is true only for 'true'", () => {
      vi.stubEnv('LOG_PII', 'true');
      expect(isPiiLoggingEnabled()).toBe(true);
    });
  });

  describe('describeErrorForLogging', () => {
    it('reports only class and code by default', () => {
      expect(describeErrorForLogging(typed())).toEqual({ name: 'Error', code: 'ENOENT' });
    });

    it('reports the class of a typed error with no code', () => {
      expect(describeErrorForLogging(new DataNotFoundError('NOAA', 'zqquery Street 7731 missing')))
        .toEqual({ name: 'DataNotFoundError' });
    });

    it('stringifies a numeric code', () => {
      expect(describeErrorForLogging(Object.assign(new Error('x'), { code: 503 })))
        .toEqual({ name: 'Error', code: '503' });
    });

    it('omits a non-finite numeric code', () => {
      const result = describeErrorForLogging(Object.assign(new Error('x'), { code: NaN }));
      expect(result).toEqual({ name: 'Error' });
      expect('code' in result).toBe(false);
    });

    it('omits an object code, with no code key', () => {
      const result = describeErrorForLogging(Object.assign(new Error('x'), { code: { a: 1 } }));
      expect(result).toEqual({ name: 'Error' });
      expect(Object.keys(result)).toEqual(['name']);
    });

    it('reports a thrown string as its type', () => {
      expect(describeErrorForLogging('zqquery Street 7731')).toEqual({ name: 'string' });
    });

    it('reports undefined as its type', () => {
      expect(describeErrorForLogging(undefined)).toEqual({ name: 'undefined' });
    });

    it('reports null as object', () => {
      expect(describeErrorForLogging(null)).toEqual({ name: 'object' });
    });

    it('never throws on a hostile getter', () => {
      const hostile = new Proxy({}, {
        get() {
          throw new Error('boom');
        }
      });
      let result: unknown;
      expect(() => {
        result = describeErrorForLogging(hostile);
      }).not.toThrow();
      expect(result).toEqual({ name: 'unknown' });
    });

    it('adds message and stack under LOG_PII', () => {
      vi.stubEnv('LOG_PII', 'true');
      const result = describeErrorForLogging(typed());
      expect(result.name).toBe('Error');
      expect(result.code).toBe('ENOENT');
      expect(result.message).toBe('zqquery Street 7731 not found');
      expect(typeof result.stack).toBe('string');
    });

    it('adds a stringified message but no stack for a non-Error under LOG_PII', () => {
      vi.stubEnv('LOG_PII', 'true');
      expect(describeErrorForLogging('zqraw7731')).toEqual({ name: 'string', message: 'zqraw7731' });
    });
  });

  describe('redactCoordinatesForLogging', () => {
    it('rounds to 2 dp when LOG_PII is off', () => {
      expect(redactCoordinatesForLogging(47.618273, -122.351946)).toEqual({ lat: 47.62, lon: -122.35 });
    });

    it('passes full precision under LOG_PII', () => {
      vi.stubEnv('LOG_PII', 'true');
      expect(redactCoordinatesForLogging(47.618273, -122.351946)).toEqual({ lat: 47.618273, lon: -122.351946 });
    });
  });
});

type LogRecord = { message: string; metadata?: Record<string, unknown> };

describe('success-path log privacy', () => {
  let savedLevel: LogLevel;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let dir: string;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    savedLevel = logger.getLevel();
    logger.setLevel(LogLevel.DEBUG);
    vi.stubEnv('LOG_PII', '');
    dir = mkdtempSync(join(tmpdir(), 'log-privacy-'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    logger.setLevel(savedLevel);
    errorSpy.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  });

  const records = (): LogRecord[] =>
    errorSpy.mock.calls.map((call: unknown[]) => JSON.parse(String(call[0])) as LogRecord);
  const find = (message: string): LogRecord[] => records().filter((r) => r.message === message);
  const whole = (): string => JSON.stringify(records());

  const driveStore = (): void => {
    const store = new LocationStore(join(dir, 'locations.json'));
    const input = {
      name: NAME,
      latitude: 47.618273,
      longitude: -122.351946,
      notes: NOTES,
      alternateNames: [ALT],
      description: DESC
    };
    store.set('ZqAlias7731', input);
    store.set('ZqAlias7731', { ...input, notes: NOTES + ' changed' });
    store.remove(ALIAS);
  };

  const driveNominatim = async (): Promise<{ get: ReturnType<typeof vi.spyOn> }> => {
    const svc = new NominatimService();
    const get = vi
      .spyOn((svc as unknown as { client: AxiosInstance }).client, 'get')
      .mockResolvedValue({ data: { address: { country_code: 'us' } } });
    vi.spyOn(svc as unknown as { enforceRateLimit: () => Promise<void> }, 'enforceRateLimit')
      .mockResolvedValue();
    await svc.reverseCountry(47.618273, -122.351946);
    await svc.reverseCountry(47.618273, -122.351946);
    expect(get).toHaveBeenCalledTimes(1);
    return { get };
  };

  /** Drives NominatimService's error mapper at 400 (body quoting a 6-dp coordinate), 429 and 403. */
  const NOMINATIM_400_ERROR = 'Invalid coordinates 47.618273,-122.351946';
  const driveNominatimErrors = async (): Promise<void> => {
    const svc = new NominatimService();
    const handleError = (e: AxiosError): Promise<never> =>
      (svc as unknown as { handleError: (e: AxiosError) => Promise<never> }).handleError(e);
    const at = (status: number, data: unknown): AxiosError => {
      const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
      const response = { status, statusText: '', headers: {}, config, data } as AxiosResponse;
      return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response);
    };
    await expect(handleError(at(400, { error: NOMINATIM_400_ERROR }))).rejects.toThrow();
    await expect(handleError(at(429, {}))).rejects.toThrow();
    await expect(handleError(at(403, {}))).rejects.toThrow();
  };

  /** Drives the NOAA and Open-Meteo mappers at 400 with a body quoting a 6-dp coordinate. */
  const CORE_UPSTREAM_TEXT = 'Invalid point 47.618273,-122.351946';
  const driveCoreMapperErrors = async (): Promise<void> => {
    const at = (status: number, data: unknown): AxiosError => {
      const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
      const response = { status, statusText: '', headers: {}, config, data } as AxiosResponse;
      return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response);
    };
    const om = new OpenMeteoServiceImpl();
    const noaa = new NOAAServiceImpl();
    await expect(
      (om as unknown as { handleError: (e: AxiosError) => Promise<never> }).handleError(
        at(400, { reason: CORE_UPSTREAM_TEXT })
      )
    ).rejects.toThrow();
    await expect(
      (noaa as unknown as { handleError: (e: AxiosError) => Promise<never> }).handleError(
        at(400, { detail: CORE_UPSTREAM_TEXT })
      )
    ).rejects.toThrow();
    // The fire-weather retry: both requests are answered 400, so the retry warn is written, then it rejects.
    const fire = new OpenMeteoServiceImpl();
    stubAdapter((fire as unknown as { forecastClient: AxiosInstance }).forecastClient, {
      status: 400,
      data: { reason: CORE_UPSTREAM_TEXT }
    });
    await expect(fire.getCurrentConditions(35.676213, 139.650312, IMPERIAL_PREFERENCES, true)).rejects.toThrow();
  };

  const driveGeocoding = async (): Promise<void> => {
    const svc = new GeocodingService();
    const providers = svc as unknown as Record<'census' | 'nominatim' | 'openmeteo', { client: AxiosInstance }>;
    const gets = (['census', 'nominatim', 'openmeteo'] as const).map((k) =>
      vi.spyOn(providers[k].client, 'get').mockResolvedValue({ data: {} })
    );
    await expect(svc.geocode(QUERY, 1)).rejects.toThrow();
    expect(gets.some((g) => g.mock.calls.length > 0)).toBe(true);
  };

  const driveForecastFallback = async (): Promise<void> => {
    const f = forecastFakes();
    await handleGetForecast(
      { ...TORONTO },
      f.noaa as unknown as NOAAService,
      f.openMeteo as unknown as OpenMeteoService,
      noStore,
      noGeocoder,
      { isAvailable: () => false } as unknown as NCEIService
    );
    expect(f.noaa.getPointData).toHaveBeenCalled();
    expect(f.openMeteo.getForecast).toHaveBeenCalledTimes(1);
  };

  const driveCurrentFallback = async (): Promise<void> => {
    const f = currentFakes();
    await handleGetCurrentConditions(
      { ...TORONTO },
      f.noaa as unknown as NOAAService,
      f.openMeteo as unknown as OpenMeteoService,
      f.ncei as unknown as NCEIService,
      noStore,
      noGeocoder
    );
    expect(f.noaa.getStations).toHaveBeenCalled();
    expect(f.openMeteo.getCurrentConditions).toHaveBeenCalledTimes(1);
  };

  const driveHistoricalFallback = async (): Promise<void> => {
    // Far from a clock change, so that "two days ago" has the offset of today. Restored in afterEach.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-15T18:00:00Z') });
    const f = historicalFakes();
    await handleGetHistoricalWeather(
      { ...TORONTO, start_date: recentDate(2), end_date: recentDate(1) },
      f.noaa as unknown as NOAAService,
      f.openMeteo as unknown as OpenMeteoService,
      noStore,
      noGeocoder
    );
    expect(f.noaa.getHistoricalObservations).toHaveBeenCalledTimes(1);
    expect(f.openMeteo.getHistoricalWeather).toHaveBeenCalledTimes(1);
  };

  const FALLBACK_DRIVES: Array<[string, string, () => Promise<void>]> = [
    ['get_forecast', 'NOAA rejected auto-routed location; falling back to Open-Meteo', driveForecastFallback],
    ['get_current_conditions', 'NOAA rejected auto-routed location; falling back to Open-Meteo', driveCurrentFallback],
    ['get_historical_weather', 'NOAA rejected recent-date historical location; falling back to Open-Meteo', driveHistoricalFallback]
  ];

  const driveRainViewerClamp = (): void => {
    new RainViewerService().buildCoordinateTileUrl(
      { time: 1699999999, path: '/v2/radar/1699999999' },
      89.123456,
      10.123456
    );
  };

  // minLon > maxLon before clamping, so it still inverts afterwards.
  const BBOX = { minLat: 10.123456, maxLat: 11.123456, minLon: 20.123456, maxLon: 10.987654 };
  const driveBboxClamp = (): void => {
    const result = clampBoundingBox({ ...BBOX });
    expect(result.maxLon).toBe(result.minLon); // the invert branch really ran
  };

  const driveNormals = async (): Promise<void> => {
    const openMeteo = {
      getClimateNormals: vi.fn().mockResolvedValue({
        tempHigh: 65, tempLow: 45, precipitation: 0.1, source: 'Open-Meteo', month: 1, day: 1
      })
    };
    await getClimateNormals(
      openMeteo as unknown as OpenMeteoService,
      undefined,
      SEATTLE.latitude,
      SEATTLE.longitude,
      1,
      1
    );
    expect(openMeteo.getClimateNormals).toHaveBeenCalledTimes(1);
  };

  // Minimal met.no fake copied from tests/unit/forecast-metno-fallback.test.ts
  // (buildMetnoFake / buildMetnoAggregate / buildMetnoDay, ~:145-195). That file
  // is a lock and is not edited.
  const metnoAggregate = () => {
    const days = Array.from({ length: 2 }, (_, i) => {
      const date = `2026-09-${String(11 + i).padStart(2, '0')}`;
      return {
        date,
        startsAt: `${date}T00:00:00.000+02:00`,
        hoursCovered: 24,
        complete: true,
        temperatureMaxC: 17,
        temperatureMinC: 10,
        temperatureBasis: 'window',
        precipitationMm: 0,
        precipitationProbabilityMaxPct: 10,
        windSpeedMaxMps: 4,
        windFromDirectionDeg: 180,
        symbolCode: 'partlycloudy_day'
      };
    });
    return {
      timezone: 'Europe/Oslo',
      elevationM: 20,
      days,
      completeDayCount: days.length,
      entriesSeen: 8,
      entriesAggregated: 8,
      entriesTrimmed: false
    };
  };

  const driveMetnoFallback = async (): Promise<void> => {
    const noaa = {};
    const openMeteo = {
      getForecast: vi
        .fn()
        .mockRejectedValue(new ServiceUnavailableError('OpenMeteo', 'OpenMeteo API is currently unavailable')),
      getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`)
    };
    const metno = { getForecast: vi.fn().mockResolvedValue(metnoAggregate()) };
    await handleGetForecast(
      { ...TOKYO, days: 5 },
      noaa as unknown as NOAAService,
      openMeteo as unknown as OpenMeteoService,
      noStore,
      noGeocoder,
      { isAvailable: () => false } as unknown as NCEIService,
      undefined,
      undefined,
      metno as unknown as MetnoService
    );
    expect(openMeteo.getForecast).toHaveBeenCalledTimes(1);
    expect(metno.getForecast).toHaveBeenCalledTimes(1);
  };

  // 65 members > the 64-member parse ceiling (MAX_MEMBER_SERIES, ensembleSpread.ts:58).
  // Only temperature_2m_max carries members: the ceiling is per variable.
  const driveEnsembleCeiling = async (): Promise<void> => {
    const daily: Record<string, unknown> = {
      time: ['2026-09-11', '2026-09-12'],
      temperature_2m_max: [80, 81]
    };
    for (let m = 1; m <= 65; m++) {
      daily[`temperature_2m_max_member${String(m).padStart(2, '0')}`] = [78 + (m % 5), 79 + (m % 5)];
    }
    const openMeteo = {
      getEnsembleSpread: vi.fn().mockResolvedValue({
        latitude: 35.68,
        longitude: 139.65,
        generationtime_ms: 0.1,
        utc_offset_seconds: 32400,
        timezone: 'Asia/Tokyo',
        timezone_abbreviation: 'JST',
        elevation: 40,
        daily
      }),
      getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`)
    };
    await handleGetForecast(
      { ...TOKYO, ensemble_spread: true },
      {} as unknown as NOAAService,
      openMeteo as unknown as OpenMeteoService,
      noStore,
      noGeocoder,
      { isAvailable: () => false } as unknown as NCEIService
    );
    expect(openMeteo.getEnsembleSpread).toHaveBeenCalledTimes(1);
  };

  describe('default logs — success path', () => {
    it('marine NOAA-fallback line carries no upstream text', async () => {
      const getMarine = await driveMarineFallback();
      expect(getMarine).toHaveBeenCalledTimes(1);
      const lines = find('NOAA marine data failed, falling back to Open-Meteo');
      expect(lines).toHaveLength(1);
      expect(lines[0]!.metadata).toEqual({ latitude: 43.01, longitude: -86, name: 'InvalidLocationError' });
      expect(whole()).not.toContain('Zqmarine');
      expect(whole()).not.toContain('43.0128');
      expect(whole()).not.toContain('86.0041');
    });

    it('marine NOAA-fallback line keeps a wrapped transport code', async () => {
      const timeout = Object.assign(new Error(`timeout at ${MARINE_UPSTREAM}`), { code: 'ECONNABORTED' });
      await driveMarineFallback(new ServiceUnavailableError('NOAA', timeout));
      const lines = find('NOAA marine data failed, falling back to Open-Meteo');
      expect(lines).toHaveLength(1);
      expect(lines[0]!.metadata).toEqual({ latitude: 43.01, longitude: -86, name: 'ServiceUnavailableError', code: 'ECONNABORTED' });
      expect(whole()).not.toContain('Zqmarine');
    });

    it('NCEI fallback line carries no CDO text', async () => {
      await driveNceiFallback(new DataNotFoundError('NCEI', NCEI_UPSTREAM));
      const lines = find('NCEI climate normals failed, falling back to Open-Meteo');
      expect(lines).toHaveLength(1);
      expect(lines[0]!.metadata).toEqual({ lat: 39.74, lon: -104.99, month: 7, day: 4, name: 'DataNotFoundError' });
      expect(whole()).not.toContain('Zqncei');
      expect(whole()).not.toContain('tk-ncei-hyg-7731');
      expect(whole()).not.toContain('39.7392');
      expect(whole()).not.toContain('104.9902');
    });

    it('NCEI fallback line keeps a wrapped transport code', async () => {
      const cause = Object.assign(new Error(NCEI_UPSTREAM), { code: 'ECONNABORTED' });
      await driveNceiFallback(new ServiceUnavailableError('NCEI', 'Request timed out', cause));
      const lines = find('NCEI climate normals failed, falling back to Open-Meteo');
      expect(lines).toHaveLength(1);
      expect(lines[0]!.metadata).toEqual({ lat: 39.74, lon: -104.99, month: 7, day: 4, name: 'ServiceUnavailableError', code: 'ECONNABORTED' });
      expect(whole()).not.toContain('Zqncei');
    });

    it('saved-location lines carry no alias, name, notes, alternate name, description or coordinates', () => {
      driveStore();
      expect(find('Created new saved location')).toHaveLength(1);
      const updated = find('Updated saved location');
      expect(updated).toHaveLength(1);
      expect(updated[0].metadata?.isUpdate).toBe(true);
      expect(find('Removed saved location')).toHaveLength(1);
      const all = whole().toLowerCase();
      for (const needle of [ALIAS, NAME, NOTES, ALT, DESC, '47.618', '122.351']) {
        expect(all).not.toContain(needle.toLowerCase());
      }
    });

    it('nominatim reverse-country lines carry no coordinate finer than 2 dp', async () => {
      await driveNominatim();
      const req = find('Nominatim reverse geocoding request');
      expect(req).toHaveLength(1);
      expect(req[0].metadata).toEqual({ lat: 47.62, lon: -122.35 });
      const hit = find('Nominatim reverse-country cache hit');
      expect(hit).toHaveLength(1);
      expect(hit[0].metadata).toEqual({ lat: 47.62, lon: -122.35 });
      const all = whole();
      for (const needle of ['47.618', '122.351']) {
        expect(all).not.toContain(needle);
      }
    });

    it('nominatim error lines (400, 429, 403) carry no upstream error text or coordinate', async () => {
      await driveNominatimErrors();
      const bad = find('Invalid request parameters');
      expect(bad).toHaveLength(1);
      expect(bad[0].metadata).toEqual({ service: 'Nominatim', securityEvent: true });
      expect(find('Rate limit exceeded')).toHaveLength(1);
      expect(find('Nominatim access forbidden')).toHaveLength(1);
      const all = whole();
      for (const needle of ['47.618', '122.351']) {
        expect(all).not.toContain(needle);
      }
    });

    it('NOAA and Open-Meteo 400 lines carry no upstream text or coordinate', async () => {
      await driveCoreMapperErrors();
      const bad = find('Invalid request parameters');
      const om = bad.filter((r) => r.metadata?.service === 'OpenMeteo');
      const noaa = bad.filter((r) => r.metadata?.service === 'NOAA');
      // Direct call plus the two fire-weather requests.
      expect(om).toHaveLength(3);
      for (const r of om) {
        expect(r.metadata).toEqual({ service: 'OpenMeteo', securityEvent: true });
      }
      expect(noaa).toHaveLength(1);
      expect(noaa[0].metadata).toEqual({ service: 'NOAA', status: 400, securityEvent: true });
      const retry = find('Fire-weather variables rejected by Open-Meteo; retrying current conditions without them');
      expect(retry).toHaveLength(1);
      expect(retry[0].metadata).not.toHaveProperty('reason');
      const all = whole();
      for (const needle of ['47.618', '122.351', 'Invalid point']) {
        expect(all).not.toContain(needle);
      }
    });

    it('geocoding debug lines carry no query', async () => {
      await driveGeocoding();
      const lines = records().filter((r) => /^(Census\.gov|Nominatim|Open-Meteo) geocode/.test(r.message));
      expect(lines.length).toBeGreaterThan(0);
      expect(whole()).not.toContain(QUERY);
    });

    it.each(FALLBACK_DRIVES)('%s NOAA-fallback line rounds the coordinates', async (_tool, message, drive) => {
      await drive();
      const lines = find(message);
      expect(lines).toHaveLength(1);
      expect(lines[0].metadata?.lat).toBe(43.65);
      expect(lines[0].metadata?.lon).toBe(-79.38);
      expect(lines[0].metadata?.fallback).toBe(true);
      expect(whole()).not.toContain('43.653');
      expect(whole()).not.toContain('79.383');
    });

    it('rainviewer clamp line rounds the original latitude', () => {
      driveRainViewerClamp();
      const lines = find('Latitude clamped to Web Mercator safe range');
      expect(lines).toHaveLength(1);
      expect(lines[0].metadata?.original).toBe(89.12);
      expect(whole()).not.toContain('89.123');
    });

    it('METAR bbox clamp line rounds every corner', () => {
      driveBboxClamp();
      const lines = find('Clamped METAR bbox would invert; narrowing to a single-longitude line');
      expect(lines).toHaveLength(1);
      expect(lines[0].metadata?.original).toEqual({
        sw: { lat: 10.12, lon: 20.12 },
        ne: { lat: 11.12, lon: 10.99 }
      });
      for (const raw of ['10.123', '11.123', '20.123', '10.987']) {
        expect(whole()).not.toContain(raw);
      }
    });

    it('climate normals line rounds the coordinates', async () => {
      await driveNormals();
      const lines = find('Using Open-Meteo for climate normals');
      expect(lines).toHaveLength(1);
      expect(lines[0].metadata?.lat).toBe(47.62);
      expect(lines[0].metadata?.lon).toBe(-122.35);
      expect(whole()).not.toContain('47.618');
      expect(whole()).not.toContain('122.351');
    });

    it('MET Norway fallback line rounds the coordinates', async () => {
      await driveMetnoFallback();
      const lines = find('Open-Meteo failed transiently; fell back to MET Norway');
      expect(lines).toHaveLength(1);
      expect(lines[0].metadata?.lat).toBe(35.68);
      expect(lines[0].metadata?.lon).toBe(139.65);
      expect(whole()).not.toContain('35.676');
      expect(whole()).not.toContain('139.650');
    });

    it('ensemble ceiling line rounds the coordinates', async () => {
      await driveEnsembleCeiling();
      const lines = find('Ensemble member series exceeded the parse ceiling');
      expect(lines).toHaveLength(1);
      expect(lines[0].metadata?.lat).toBe(35.68);
      expect(lines[0].metadata?.lon).toBe(139.65);
      expect(whole()).not.toContain('35.676');
      expect(whole()).not.toContain('139.650');
    });
  });

  describe('LOG_PII opt-in — success path', () => {
    beforeEach(() => {
      vi.stubEnv('LOG_PII', 'true');
    });

    it('marine NOAA-fallback line carries the upstream text under LOG_PII', async () => {
      await driveMarineFallback();
      const lines = find('NOAA marine data failed, falling back to Open-Meteo');
      expect(lines).toHaveLength(1);
      const metadata = lines[0]!.metadata as Record<string, unknown>;
      expect(metadata.message).toBe(MARINE_UPSTREAM);
      expect(metadata.name).toBe('InvalidLocationError');
      expect(typeof metadata.stack).toBe('string');
    });

    it('NCEI fallback line carries the upstream text under LOG_PII', async () => {
      await driveNceiFallback(new DataNotFoundError('NCEI', NCEI_UPSTREAM));
      const lines = find('NCEI climate normals failed, falling back to Open-Meteo');
      expect(lines).toHaveLength(1);
      const metadata = lines[0]!.metadata as Record<string, unknown>;
      expect(metadata.message).toBe(NCEI_UPSTREAM);
      expect(metadata.name).toBe('DataNotFoundError');
    });

    it('saved-location lines carry the alias but never the name', () => {
      driveStore();
      const created = find('Created new saved location');
      expect(created).toHaveLength(1);
      expect(created[0].metadata).toEqual({ isUpdate: false, alias: ALIAS });
      expect(find('Removed saved location')[0].metadata).toEqual({ alias: ALIAS });
      expect(whole()).not.toContain(NAME);
    });

    it('nominatim reverse-country lines carry the full coordinates', async () => {
      await driveNominatim();
      const point = { lat: 47.6183, lon: -122.3519 };
      expect(find('Nominatim reverse geocoding request')[0].metadata).toEqual(point);
      expect(find('Nominatim reverse-country cache hit')[0].metadata).toEqual(point);
    });

    it('the nominatim 400 line carries the upstream error text', async () => {
      await driveNominatimErrors();
      expect(find('Invalid request parameters')[0].metadata).toEqual({
        service: 'Nominatim',
        error: NOMINATIM_400_ERROR,
        securityEvent: true,
      });
    });

    it('the NOAA and Open-Meteo 400 lines carry the upstream text', async () => {
      await driveCoreMapperErrors();
      const bad = find('Invalid request parameters');
      const om = bad.filter((r) => r.metadata?.service === 'OpenMeteo');
      const noaa = bad.filter((r) => r.metadata?.service === 'NOAA');
      expect(om).toHaveLength(3);
      expect(om[0].metadata?.reason).toBe(CORE_UPSTREAM_TEXT);
      expect(noaa).toHaveLength(1);
      expect(noaa[0].metadata?.detail).toBe(CORE_UPSTREAM_TEXT);
      const retry = find('Fire-weather variables rejected by Open-Meteo; retrying current conditions without them');
      expect(retry).toHaveLength(1);
      // plan-openmeteo-error-classes T1: the retry line no longer carries a reason (the 400 line above does).
      expect(retry[0].metadata).not.toHaveProperty('reason');
    });

    it('geocoding debug lines carry the query', async () => {
      await driveGeocoding();
      const withQuery = records().filter(
        (r) => /geocode$/.test(r.message) && r.metadata?.query === QUERY
      );
      expect(withQuery.length).toBeGreaterThan(0);
    });

    it('a fallback line carries the full coordinates', async () => {
      await driveForecastFallback();
      const lines = find('NOAA rejected auto-routed location; falling back to Open-Meteo');
      expect(lines).toHaveLength(1);
      expect(lines[0].metadata?.lat).toBe(43.653217);
      expect(lines[0].metadata?.lon).toBe(-79.383241);
    });

    it('the climate normals line carries the full coordinates', async () => {
      await driveNormals();
      const lines = find('Using Open-Meteo for climate normals');
      expect(lines).toHaveLength(1);
      expect(lines[0].metadata?.lat).toBe(47.618273);
      expect(lines[0].metadata?.lon).toBe(-122.351946);
    });

    it('the MET Norway fallback line carries the full coordinates', async () => {
      await driveMetnoFallback();
      const lines = find('Open-Meteo failed transiently; fell back to MET Norway');
      expect(lines).toHaveLength(1);
      expect(lines[0].metadata?.lat).toBe(35.676213);
      expect(lines[0].metadata?.lon).toBe(139.650312);
    });

    it('the ensemble ceiling line carries the full coordinates', async () => {
      await driveEnsembleCeiling();
      const lines = find('Ensemble member series exceeded the parse ceiling');
      expect(lines).toHaveLength(1);
      expect(lines[0].metadata?.lat).toBe(35.676213);
      expect(lines[0].metadata?.lon).toBe(139.650312);
    });
  });
});

// ---------------------------------------------------------------------------
// Failure path: the dispatch catch, the summary section catch, and the two
// reverse-lookup catches (locationResolver + its alertsHandler twin).
// ---------------------------------------------------------------------------

const CITY = 'Zqcity7731';
const MISSING = 'zqmissing7731';
const FAILURE_SENTINELS = [ALIAS, NAME, NOTES, ALT, DESC, QUERY, CITY, MISSING];

describe('failure-path log privacy', () => {
  let savedLevel: LogLevel;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let dir: string;
  let store: LocationStore;
  let client: Client | undefined;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    savedLevel = logger.getLevel();
    logger.setLevel(LogLevel.DEBUG);
    vi.stubEnv('LOG_PII', '');
    clearCityGeocodeCache();
    dir = mkdtempSync(join(tmpdir(), 'log-privacy-fail-'));
    store = new LocationStore(join(dir, 'locations.json'));
    // Seeded so the not-found message lists the alias (a real leak channel).
    store.set(ALIAS, {
      name: NAME,
      latitude: SEATTLE.latitude,
      longitude: SEATTLE.longitude,
      notes: NOTES,
      alternateNames: [ALT],
      description: DESC
    });
    errorSpy.mockClear();
  });

  afterEach(async () => {
    await client?.close();
    client = undefined;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    logger.setLevel(savedLevel);
    rmSync(dir, { recursive: true, force: true });
  });

  const records = (): LogRecord[] =>
    errorSpy.mock.calls.map((call: unknown[]) => JSON.parse(String(call[0])) as LogRecord);
  const find = (message: string): LogRecord[] => records().filter((r) => r.message === message);
  const whole = (): string => JSON.stringify(records());

  // Copied from tests/unit/weather-server-factory.test.ts:98-110 (a lock).
  async function connect(): Promise<Client> {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({ locationStore: store });
    await server.connect(serverTransport);
    const c = new Client({ name: 'log-privacy-test', version: '0.0.0' });
    await c.connect(clientTransport);
    client = c;
    return c;
  }

  async function call(tool: string, args: Record<string, unknown>): Promise<string> {
    const c = await connect();
    const result = (await c.callTool({ name: tool, arguments: args })) as {
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    };
    expect(result.isError).toBe(true);
    return result.content.map((b) => b.text).join('\n');
  }

  function dispatchRecord(): LogRecord & { error?: unknown } {
    const lines = find('Tool execution error');
    expect(lines).toHaveLength(1);
    return lines[0] as LogRecord & { error?: unknown };
  }

  const drives: Array<{
    label: string;
    tool: string;
    args: Record<string, unknown>;
    userText: string;
    errorName: string;
    arrange?: () => ReturnType<typeof vi.spyOn>;
    absentCoords?: string[];
  }> = [
    {
      label: '1: a missing saved alias',
      tool: 'get_forecast',
      args: { location_name: MISSING },
      userText: `Saved location "${MISSING}" not found`,
      errorName: 'Error'
    },
    {
      label: '2: a city the geocoder cannot find',
      tool: 'get_forecast',
      args: { city_name: CITY },
      userText: `Could not find a location matching "${CITY}"`,
      errorName: 'Error',
      arrange: () => vi.spyOn(GeocodingService.prototype, 'geocode').mockResolvedValue([])
    },
    {
      label: '3: a geocoder rejection carrying the query',
      tool: 'get_forecast',
      args: { city_name: CITY },
      userText: QUERY,
      errorName: 'DataNotFoundError',
      arrange: () =>
        vi
          .spyOn(GeocodingService.prototype, 'geocode')
          .mockRejectedValue(
            new DataNotFoundError('OpenMeteo', `No locations found matching "${QUERY}".`)
          )
    },
    {
      label: '3b: a geocoder not-found rejection carrying the query',
      tool: 'get_forecast',
      args: { city_name: CITY },
      userText: QUERY,
      errorName: 'GeocodingNotFoundError',
      arrange: () =>
        vi
          .spyOn(GeocodingService.prototype, 'geocode')
          .mockRejectedValue(new GeocodingNotFoundError(`No locations found matching "${QUERY}".`))
    },
    {
      label: '3c: a geocoder outage rejection',
      tool: 'get_forecast',
      args: { city_name: CITY },
      userText: 'Location lookup is unavailable right now, so the location could not be resolved.',
      errorName: 'GeocodingServiceUnavailableError',
      arrange: () =>
        vi
          .spyOn(GeocodingService.prototype, 'geocode')
          .mockRejectedValue(
            new GeocodingServiceUnavailableError(
              'Location lookup is unavailable right now, so the location could not be resolved.'
            )
          )
    },
    {
      label: '4: an invalid latitude',
      tool: 'get_forecast',
      args: { latitude: 91.618273, longitude: SEATTLE.longitude },
      userText: 'Invalid latitude: 91.618273',
      errorName: 'Error',
      absentCoords: ['91.618', '122.351']
    },
    {
      label: '5: save_location refused, carrying every saved-location field',
      tool: 'save_location',
      args: { alias: 'zqnewalias7731', notes: NOTES, description: DESC, alternateNames: [ALT] },
      userText: 'Either location_query OR (latitude + longitude + name) must be provided',
      errorName: 'Error'
    }
  ];

  describe('default logs — failure path', () => {
    it.each(drives)('dispatch logs the call shape only — $label', async (d) => {
      const spy = d.arrange?.();
      const text = await call(d.tool, d.args);
      if (spy) expect(spy).toHaveBeenCalledTimes(1);
      // The user channel still carries the text (control).
      expect(text).toContain(d.userText);

      const rec = dispatchRecord();
      expect(rec.metadata?.tool).toBe(d.tool);
      expect(rec.metadata?.name).toBe(d.errorName);
      expect([...(rec.metadata?.argKeys as string[])].sort()).toEqual(Object.keys(d.args).sort());
      expect(rec.error).toBeUndefined();
      expect(rec.metadata).not.toHaveProperty('args');
      expect(rec.metadata).not.toHaveProperty('message');
      expect(rec.metadata).not.toHaveProperty('stack');

      const all = whole();
      for (const s of [...FAILURE_SENTINELS, 'zqnewalias7731', ...(d.absentCoords ?? [])]) {
        expect(all).not.toContain(s);
      }
    });

    it('the resolver reverse-lookup catch logs the class only', async () => {
      const reverseCountry = vi
        .fn()
        .mockRejectedValue(new Error(`reverse failed near ${QUERY}`));
      const out = await resolveCountryCode(undefined, SEATTLE.latitude, SEATTLE.longitude, {
        reverseCountry
      } as unknown as NominatimService);
      expect(reverseCountry).toHaveBeenCalledTimes(1);
      expect(out.lookupFailed).toBe(true);
      const lines = find('Reverse country lookup failed; falling back to coordinate routing');
      expect(lines).toHaveLength(1);
      expect(lines[0].metadata).toEqual({ name: 'Error' });
      expect(whole()).not.toContain(QUERY);
    });

    it('the alerts reverse-lookup catch logs the class only', async () => {
      const reverseCountry = vi
        .fn()
        .mockRejectedValue(new Error(`reverse failed near ${QUERY}`));
      // Tokyo, no Google key, no JMA service: the handler reaches the
      // not-covered result without any other upstream call.
      const result = await handleGetAlerts(
        { ...TOKYO },
        {} as unknown as NOAAService,
        noStore,
        noGeocoder,
        undefined,
        undefined,
        { reverseCountry } as unknown as NominatimService
      );
      expect(reverseCountry).toHaveBeenCalledTimes(1);
      expect(result.content.length).toBeGreaterThan(0);
      const lines = find('Reverse country lookup failed; falling back to coordinate routing');
      expect(lines).toHaveLength(1);
      expect(lines[0].metadata).toEqual({ name: 'Error' });
      expect(whole()).not.toContain(QUERY);
    });

    it('the summary section catch logs the section and class only', async () => {
      const getAlerts = vi.fn().mockRejectedValue(new Error(`section failed for ${CITY}`));
      // Every NOAA method rejects; the alerts section at a US point reaches one.
      const noaa = new Proxy({} as Record<string, unknown>, {
        get: (_t, prop) => (prop === 'then' ? undefined : getAlerts)
      });
      const result = await handleGetWeatherSummary(
        { ...SEATTLE, include: ['alerts'] },
        noaa as unknown as NOAAService,
        {} as unknown as OpenMeteoService,
        {} as unknown as NCEIService,
        noStore,
        noGeocoder
      );
      expect(getAlerts).toHaveBeenCalled();
      // The user channel is unchanged (control).
      expect(result.content[0].text).toContain(CITY);
      const lines = find('Weather summary section failed');
      expect(lines).toHaveLength(1);
      expect(lines[0].metadata).toEqual({ section: 'alerts', name: 'Error' });
      expect(whole()).not.toContain(CITY);
    });
  });

  describe('LOG_PII opt-in — failure path', () => {
    beforeEach(() => {
      vi.stubEnv('LOG_PII', 'true');
    });

    it.each([drives[0], drives[2], drives[4]])(
      'dispatch carries message, stack and args — $label',
      async (d) => {
        d.arrange?.();
        await call(d.tool, d.args);
        const rec = dispatchRecord();
        expect(typeof rec.metadata?.message).toBe('string');
        expect(typeof rec.metadata?.stack).toBe('string');
        const args = JSON.parse(String(rec.metadata?.args)) as Record<string, unknown>;
        expect(args).toEqual(d.args);
      }
    );

    it('drive 1 message names the missing alias and the saved one', async () => {
      await call('get_forecast', { location_name: MISSING });
      const message = String(dispatchRecord().metadata?.message);
      expect(message).toContain(MISSING);
      expect(message).toContain(ALIAS);
    });

    it('drive 3 message carries the query', async () => {
      drives[2].arrange?.();
      await call('get_forecast', { city_name: CITY });
      expect(String(dispatchRecord().metadata?.message)).toContain(QUERY);
    });

    it('the resolver catch carries the message', async () => {
      await resolveCountryCode(undefined, SEATTLE.latitude, SEATTLE.longitude, {
        reverseCountry: vi.fn().mockRejectedValue(new Error(`reverse failed near ${QUERY}`))
      } as unknown as NominatimService);
      const rec = find('Reverse country lookup failed; falling back to coordinate routing')[0];
      expect(rec.metadata?.message).toBe(`reverse failed near ${QUERY}`);
    });
  });
});

describe('Error-argument channel — upstream sites', () => {
  // Distinct sentinels for the axios message, the stack and the response body, so a
  // hit names its channel (G62).
  const MSG_SENTINEL = 'zqerrmsg5527';
  const STACK_SENTINEL = 'zqerrstack5527';
  const BODY_SENTINEL = 'zqerrbody5527';

  let savedLevel: LogLevel;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    savedLevel = logger.getLevel();
    logger.setLevel(LogLevel.DEBUG);
    vi.stubEnv('LOG_PII', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    logger.setLevel(savedLevel);
    vi.restoreAllMocks();
  });

  const records = (): (LogRecord & Record<string, unknown>)[] =>
    errorSpy.mock.calls.map(
      (call: unknown[]) => JSON.parse(String(call[0])) as LogRecord & Record<string, unknown>
    );
  const find = (message: string) => records().filter((r) => r.message === message);

  const sentinelError = (status?: number): AxiosError => {
    const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
    const response =
      status === undefined
        ? undefined
        : ({ status, statusText: '', headers: {}, config, data: { message: BODY_SENTINEL } } as AxiosResponse);
    const err = new AxiosError(`read ${MSG_SENTINEL}`, 'ECONNRESET', config, {}, response);
    err.stack = 'AxiosError: ' + STACK_SENTINEL + '\n    at /opt/app/x.js:1:1';
    return err;
  };

  const stubGet = (target: object, rejection: unknown) =>
    vi
      .spyOn((target as { client: { get: (...a: unknown[]) => unknown } }).client, 'get')
      .mockRejectedValue(rejection);

  const driveNifc = async (): Promise<void> => {
    const service = new NIFCService();
    stubGet(service, sentinelError());
    await expect(service.queryFirePerimeters(-86, 42, -85, 43)).rejects.toThrow();
  };

  const driveNifcIncidents = async (): Promise<void> => {
    const service = new NIFCService();
    stubGet(service, sentinelError());
    await expect(service.queryIncidentLocations(-86, 42, -85, 43)).rejects.toThrow();
  };

  const driveRainViewer = async (): Promise<void> => {
    const service = new RainViewerService();
    stubGet(service, sentinelError(502));
    await expect(service.getRadarData()).rejects.toThrow();
  };

  describe('default logs', () => {
    it('NIFC logs class and code, no message, stack or error key', async () => {
      await driveNifc();
      const whole = JSON.stringify(errorSpy.mock.calls);
      expect(whole).not.toContain(MSG_SENTINEL);
      expect(whole).not.toContain(STACK_SENTINEL);
      const lines = find('NIFC query failed');
      expect(lines).toHaveLength(1);
      expect(lines[0].metadata?.name).toBe('AxiosError');
      expect(lines[0].metadata?.code).toBe('ECONNRESET');
      expect(lines[0]).not.toHaveProperty('error');
    });

    it('NIFC incident layer logs class and code, no message, stack or error key', async () => {
      await driveNifcIncidents();
      const whole = JSON.stringify(errorSpy.mock.calls);
      expect(whole).not.toContain(MSG_SENTINEL);
      expect(whole).not.toContain(STACK_SENTINEL);
      const lines = find('NIFC query failed');
      expect(lines).toHaveLength(1);
      expect(lines[0].metadata?.name).toBe('AxiosError');
      expect(lines[0].metadata?.code).toBe('ECONNRESET');
      expect(lines[0].metadata?.layer).toBe('incidents');
      expect(lines[0]).not.toHaveProperty('error');
    });

    it('RainViewer logs class, code and status, no message, stack, body or error key', async () => {
      await driveRainViewer();
      const whole = JSON.stringify(errorSpy.mock.calls);
      expect(whole).not.toContain(MSG_SENTINEL);
      expect(whole).not.toContain(STACK_SENTINEL);
      expect(whole).not.toContain(BODY_SENTINEL);
      const lines = find('RainViewer API request failed');
      expect(lines).toHaveLength(1);
      expect(lines[0].metadata?.name).toBe('AxiosError');
      expect(lines[0].metadata?.code).toBe('ECONNRESET');
      expect(lines[0].metadata?.status).toBe(502);
      expect(lines[0].metadata).not.toHaveProperty('message');
      expect(lines[0]).not.toHaveProperty('error');
    });
  });

  describe('LOG_PII opt-in', () => {
    beforeEach(() => {
      vi.stubEnv('LOG_PII', 'true');
    });

    it('NIFC carries the message, never the body', async () => {
      await driveNifc();
      const lines = find('NIFC query failed');
      expect(String(lines[0].metadata?.message)).toContain(MSG_SENTINEL);
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(BODY_SENTINEL);
    });

    it('NIFC incident layer carries the message, never the body', async () => {
      await driveNifcIncidents();
      const lines = find('NIFC query failed');
      expect(String(lines[0].metadata?.message)).toContain(MSG_SENTINEL);
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(BODY_SENTINEL);
    });

    it('RainViewer carries the message, never the body', async () => {
      await driveRainViewer();
      const lines = find('RainViewer API request failed');
      expect(String(lines[0].metadata?.message)).toContain(MSG_SENTINEL);
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(BODY_SENTINEL);
    });
  });
});

describe('Error-argument channel — normals and the saved-locations parse', () => {
  const MSG_SENTINEL = 'zqnormmsg6613';
  const STACK_SENTINEL = 'zqnormstack6613';
  // A bare word right after the colon, so V8's `Unexpected token` message quotes it.
  // Short on purpose: V8 quotes only about the first 20 characters of the input.
  const NAME_SENTINEL = 'Zqnm6613';

  let savedLevel: LogLevel;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let dir: string;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    savedLevel = logger.getLevel();
    logger.setLevel(LogLevel.DEBUG);
    vi.stubEnv('LOG_PII', '');
    dir = mkdtempSync(join(tmpdir(), 'log-privacy-channel-'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    logger.setLevel(savedLevel);
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  const records = (): (LogRecord & Record<string, unknown>)[] =>
    errorSpy.mock.calls.map(
      (call: unknown[]) => JSON.parse(String(call[0])) as LogRecord & Record<string, unknown>
    );
  const find = (message: string) => records().filter((r) => r.message === message);

  const driveNormals = async (): Promise<void> => {
    const service = new OpenMeteoServiceImpl();
    service.clearCache();
    const err = Object.assign(new Error(`archive failed ${MSG_SENTINEL}`), { code: 'ECONNRESET' });
    err.stack = 'Error: ' + STACK_SENTINEL + '\n    at /opt/app/x.js:1:1';
    vi.spyOn(service as unknown as { makeRequest: () => Promise<unknown> }, 'makeRequest').mockRejectedValue(err);
    await expect(service.getClimateNormals(42.96, -85.67, 1, 15)).rejects.toThrow();
  };

  describe('climate normals table', () => {
    it('default: class and code, no message, stack or error key', async () => {
      await driveNormals();
      const whole = JSON.stringify(errorSpy.mock.calls);
      expect(whole).not.toContain(MSG_SENTINEL);
      expect(whole).not.toContain(STACK_SENTINEL);
      const lines = find('Failed to compute climate normals table');
      expect(lines).toHaveLength(1);
      expect(lines[0].metadata?.name).toBe('Error');
      expect(lines[0].metadata?.code).toBe('ECONNRESET');
      expect(lines[0]).not.toHaveProperty('error');
    });

    it('LOG_PII=true: the message rides along', async () => {
      vi.stubEnv('LOG_PII', 'true');
      await driveNormals();
      const lines = find('Failed to compute climate normals table');
      expect(String(lines[0].metadata?.message)).toContain(MSG_SENTINEL);
    });
  });

  describe('saved-locations parse failure', () => {
    const BYTES = `{"home": ${NAME_SENTINEL} WA}`;

    it('premise: JSON.parse quotes the sentinel in its message', () => {
      let caught: unknown;
      try {
        JSON.parse(BYTES);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(SyntaxError);
      expect((caught as SyntaxError).message).toContain(NAME_SENTINEL);
    });

    it.each([
      ['default', ''],
      ['LOG_PII=true', 'true']
    ])('%s: path and class only, file untouched', (_label, pii) => {
      vi.stubEnv('LOG_PII', pii);
      const path = join(dir, 'locations.json');
      writeFileSync(path, BYTES);
      const before = readFileSync(path);

      expect(() => new LocationStore(path).load()).toThrow(LocationStoreUnreadableError);

      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(NAME_SENTINEL);
      const lines = find('Failed to parse saved locations');
      expect(lines).toHaveLength(1);
      expect(lines[0].metadata?.name).toBe('SyntaxError');
      expect(lines[0].metadata?.path).toBe(path);
      expect(lines[0].metadata).not.toHaveProperty('message');
      expect(lines[0]).not.toHaveProperty('error');
      expect(readFileSync(path).equals(before)).toBe(true);
    });
  });
});
