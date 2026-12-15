/**
 * The circuit breaker on `EcccSwobService`: what it is set to, where its state lives, what the switch
 * does, what a resting source leaks, and what `get_current_conditions` shows while the source rests.
 * `axios` is mocked at `create`; the clock is a spy on `performance.now`. Services are built before any
 * fake timer (G133). Each section case builds its own service and its own GET mock (G166).
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => {
  process.env.CACHE_ENABLED = 'true';
  return { mockGet: vi.fn() };
});

vi.mock('axios', () => ({
  default: { create: () => ({ get: (...args: unknown[]): unknown => mockGet(...args) }) }
}));

import { EcccSwobService } from '../../src/services/ecccSwob.js';
import { CIRCUIT_BREAKER } from '../../src/config/circuitBreaker.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import type { SwobReadingsSource } from '../../src/handlers/swobSection.js';
import type { UnitPreferences } from '../../src/config/units.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { AviationWeatherService } from '../../src/services/aviationWeather.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import { DataNotFoundError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';

const BANFF_BODY: unknown = JSON.parse(
  readFileSync(new URL('../fixtures/eccc-swob/banff.json', import.meta.url), 'utf8')
);
/** The moment the captures were taken (G67). */
const NOW = Date.parse('2026-12-13T22:46:00Z');
const SKIPPED = 'ECCC station readings request skipped: the source is resting';
const HEADING = '## Measured nearby (Environment Canada)';

const BANFF = { latitude: 51.18, longitude: -115.57 };
const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };

function hang(message = 'boom'): Error {
  return Object.assign(new Error(message), { code: 'ECONNABORTED' });
}

describe('EcccSwobService breaker', () => {
  let clock: number;
  const savedEnabled = CIRCUIT_BREAKER.enabled;

  const ask = (service: EcccSwobService, n: number): Promise<unknown> =>
    service.getReadingsNear(40 + n, -100).catch((e: unknown) => (e as Error).message);

  beforeEach(() => {
    mockGet.mockReset();
    clock = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    for (const level of ['warn', 'info', 'debug', 'error'] as const) {
      vi.spyOn(logger, level).mockImplementation(() => undefined);
    }
  });

  afterEach(() => {
    CIRCUIT_BREAKER.enabled = savedEnabled;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('the constants are these literals', () => {
    expect(CIRCUIT_BREAKER).toEqual({
      enabled: true,
      failureThreshold: 3,
      restMs: 60_000,
      maxRestMs: 600_000
    });
  });

  it('three failures at three points rest the source for 60 000 ms, then one request goes', async () => {
    const service = new EcccSwobService();
    mockGet.mockRejectedValue(hang());
    for (let i = 0; i < 3; i++) await ask(service, i);
    expect(mockGet).toHaveBeenCalledTimes(3);

    expect(await ask(service, 3)).toBe(SKIPPED);
    expect(mockGet).toHaveBeenCalledTimes(3);

    clock += 59_999;
    expect(await ask(service, 4)).toBe(SKIPPED);
    expect(mockGet).toHaveBeenCalledTimes(3);

    clock += 1;
    await ask(service, 5);
    expect(mockGet).toHaveBeenCalledTimes(4);
  });

  it('two instances do not share state', async () => {
    const first = new EcccSwobService();
    const second = new EcccSwobService();
    mockGet.mockRejectedValue(hang());
    for (let i = 0; i < 3; i++) await ask(first, i);
    expect(await ask(first, 3)).toBe(SKIPPED);
    expect(mockGet).toHaveBeenCalledTimes(3);

    mockGet.mockReset();
    mockGet.mockRejectedValue(hang());
    await ask(second, 4);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('with the switch off at construction, five failures are five requests', async () => {
    CIRCUIT_BREAKER.enabled = false;
    const service = new EcccSwobService();
    mockGet.mockRejectedValue(hang());
    for (let i = 0; i < 5; i++) await ask(service, i);
    expect(mockGet).toHaveBeenCalledTimes(5);
  });

  it('no thrown text or log argument holds a URL, a host, a coordinate or a station name', async () => {
    const service = new EcccSwobService();
    const leaky = hang('timeout https://api.weather.gc.ca/collections?bbox=51.18,-115.57 BANFF CS');
    mockGet.mockRejectedValue(leaky);
    const thrown: unknown[] = [];
    for (let i = 0; i < 5; i++) {
      thrown.push(await service.getReadingsNear(51.18, -115.57 - i / 100).catch((e: unknown) => (e as Error).message));
    }
    expect(thrown).toContain(SKIPPED);
    clock += 60_000;
    mockGet.mockResolvedValue({ data: BANFF_BODY, status: 200 });
    await service.getReadingsNear(51.18, -115.57);
    const logged: unknown[][] = [];
    for (const spy of [logger.warn, logger.info, logger.debug, logger.error]) {
      logged.push(...vi.mocked(spy).mock.calls);
    }
    const text = JSON.stringify([thrown, logged]);
    // Both state lines are in the set, so the search below reads them.
    expect(text).toContain('"state":"opened"');
    expect(text).toContain('"state":"recovered"');
    for (const secret of ['api.weather.gc.ca', 'https', '51.18', '51.1', '115.5', 'BANFF']) {
      expect(text).not.toContain(secret);
    }
  });
});

// ---------------------------------------------------------------------------
// The section through the real service
// ---------------------------------------------------------------------------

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
      wind_gusts_10m: 8
    },
    daily: {
      time: ['2026-12-13'],
      temperature_2m_max: [f ? 29 : -1.7],
      temperature_2m_min: [f ? 14 : -10]
    }
  } as unknown as OpenMeteoForecastResponse;
}

type Result = Awaited<ReturnType<typeof handleGetCurrentConditions>>;

const NOAA_STATIONS = {
  type: 'FeatureCollection',
  features: [
    {
      properties: {
        '@id': 'https://api.weather.gov/stations/KBFI',
        stationIdentifier: 'KBFI',
        name: 'Boeing Field',
        timeZone: 'America/Los_Angeles'
      }
    }
  ]
};

const NOAA_OBSERVATION = {
  properties: {
    station: 'https://api.weather.gov/stations/KBFI',
    timestamp: new Date(NOW - 30 * 60_000).toISOString(),
    textDescription: 'Clear',
    temperature: { unitCode: 'wmoUnit:degC', value: 5 }
  }
};

/** The 13 arguments of an answer with no station source, then the station source when one is given. */
function run(args: { latitude: number; longitude: number; source?: string; units?: string }, swob?: SwobReadingsSource): Promise<Result> {
  const nominatim = nominatimWithMock(async () => 'ca').service;
  const noaa = {
    // As in life: NOAA answers for Seattle and refuses Banff.
    getStations: vi.fn(async () => {
      if (args.latitude === SEATTLE.latitude) return NOAA_STATIONS;
      throw new DataNotFoundError('NOAA', 'Unable to provide data for requested point');
    }),
    getLatestObservation: vi.fn(async () => NOAA_OBSERVATION),
    getGridpointDataByCoordinates: vi.fn(async () => {
      throw new Error('not needed for this fixture');
    })
  };
  return handleGetCurrentConditions(
    args,
    noaa as unknown as NOAAService,
    {
      getCurrentConditions: vi.fn(async (_la: number, _lo: number, prefs?: UnitPreferences) =>
        openMeteoResponse(prefs)
      ),
      getWeatherDescription: (code: number) => `TESTWX-${code}`
    } as unknown as OpenMeteoService,
    { isAvailable: () => false } as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    undefined,
    { getMetarsInBoundingBox: vi.fn(async () => []) } as unknown as AviationWeatherService,
    undefined,
    undefined,
    undefined,
    undefined,
    nominatim,
    ...(swob === undefined ? [] : ([swob] as [SwobReadingsSource]))
  );
}

const textOf = (result: Result): string => result.content.map((block) => block.text).join('\n');

describe('get_current_conditions while the station source rests', () => {
  beforeEach(() => {
    mockGet.mockReset();
    for (const level of ['warn', 'info', 'debug', 'error'] as const) {
      vi.spyOn(logger, level).mockImplementation(() => undefined);
    }
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(['metric', 'imperial'] as const)(
    '%s: the answer while resting is the answer while failing and the answer with no service',
    async (units) => {
      const args = { ...BANFF, units, source: 'openmeteo' };
      // Services first, then the clock (G133). A separate service and GET mock for the control (G166).
      const control = new EcccSwobService();
      const failing = new EcccSwobService();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(NOW);

      const without = textOf(await run(args));

      mockGet.mockResolvedValue({ data: BANFF_BODY, status: 200 });
      const shown = textOf(await run(args, control));
      expect(shown.split('\n').filter((line) => line === HEADING)).toHaveLength(1);
      expect(shown.startsWith(without)).toBe(true);
      expect(mockGet).toHaveBeenCalledTimes(1);

      mockGet.mockReset();
      mockGet.mockRejectedValue(hang());
      const failed = textOf(await run(args, failing));
      expect(failed).toBe(without);
      await run(args, failing);
      await run(args, failing);
      expect(mockGet).toHaveBeenCalledTimes(3);

      vi.mocked(logger.warn).mockClear();
      const resting = textOf(await run(args, failing));
      expect(mockGet).toHaveBeenCalledTimes(3);
      expect(resting).toBe(without);
      expect(vi.mocked(logger.warn)).not.toHaveBeenCalled();
    }
  );

  // The section is requested before the provider is known, so a NOAA answer counts too.
  it('Banff, Seattle, Banff all failing open the one breaker, then a fourth ask sends nothing', async () => {
    const service = new EcccSwobService();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    mockGet.mockRejectedValue(hang());

    await run({ ...BANFF, source: 'openmeteo' }, service);
    const seattle = textOf(await run(SEATTLE, service));
    expect(seattle).toContain('*Data source: NOAA National Weather Service*');
    await run({ ...BANFF, source: 'openmeteo' }, service);
    expect(mockGet).toHaveBeenCalledTimes(3);

    await run({ ...BANFF, source: 'openmeteo' }, service);
    expect(mockGet).toHaveBeenCalledTimes(3);
  });
});
