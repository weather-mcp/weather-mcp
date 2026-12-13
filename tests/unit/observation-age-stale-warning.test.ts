/**
 * The stale-observation warning and the `**Time:**` age for an hour-band age.
 *
 * The shipped limit is 120 minutes, so a 1-hour warning cannot occur in
 * production. The limit is a constant, so it is lowered to 30 here to reach it.
 * Fakes and the pinned clock follow tests/unit/noaa-staleness.test.ts.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ObservationResponse, StationCollectionResponse } from '../../src/types/noaa.js';
import { textOf } from '../helpers/toolResult.js';

vi.mock('../../src/config/displayThresholds.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/config/displayThresholds.js')>();
  return {
    ...real,
    DisplayThresholds: {
      ...real.DisplayThresholds,
      currentConditions: { ...real.DisplayThresholds.currentConditions, staleWarningMinutes: 30 },
    },
  };
});

/** Washington, DC — inside the US routing boxes, so auto routes to NOAA. */
const US_COORDS = { latitude: 38.8951, longitude: -77.0364 };

/** Pinned "now" for deterministic observation ages. */
const NOW = new Date('2026-08-13T12:00:00Z');

/** Minutes-ago helper against the pinned clock. */
function minutesAgo(minutes: number): string {
  return new Date(NOW.getTime() - minutes * 60_000).toISOString();
}

function buildObservation(stationId: string, timestamp: string): ObservationResponse {
  return {
    properties: {
      '@id': `https://api.weather.gov/stations/${stationId}/observations/${timestamp}`,
      '@type': 'wx:ObservationStation',
      elevation: { unitCode: 'wmoUnit:m', value: 10 },
      station: `https://api.weather.gov/stations/${stationId}`,
      timestamp,
      textDescription: 'Sunny',
      temperature: { unitCode: 'wmoUnit:degC', value: 20 },
      dewpoint: { unitCode: 'wmoUnit:degC', value: 10 },
      windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 270 },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 10 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 },
    },
  } as unknown as ObservationResponse;
}

function buildStations(ids: Array<[id: string, name: string]>): StationCollectionResponse {
  return {
    type: 'FeatureCollection',
    features: ids.map(([stationIdentifier, name]) => ({
      properties: {
        '@id': `https://api.weather.gov/stations/${stationIdentifier}`,
        '@type': 'wx:ObservationStation',
        elevation: { unitCode: 'wmoUnit:m', value: 10 },
        stationIdentifier,
        name,
        timeZone: 'America/New_York',
      },
    })) as unknown as StationCollectionResponse['features'],
  };
}

/**
 * NOAA fake whose getLatestObservation resolves/rejects per-station.
 * `observations` maps station id -> observation or 'error'.
 */
function buildNoaaFake(
  stations: StationCollectionResponse,
  observations: Record<string, ObservationResponse | 'error'>
) {
  return {
    getStations: vi.fn().mockResolvedValue(stations),
    getLatestObservation: vi.fn().mockImplementation((stationId: string) => {
      const entry = observations[stationId];
      if (entry === undefined || entry === 'error') {
        return Promise.reject(new Error(`fetch failed for ${stationId}`));
      }
      return Promise.resolve(entry);
    }),
    getGridpointDataByCoordinates: vi.fn().mockResolvedValue({ properties: {} }),
  };
}

function buildSupportFakes() {
  return {
    openMeteo: {
      getCurrentConditions: vi.fn(),
      getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
    },
    ncei: { isAvailable: vi.fn().mockReturnValue(false) },
    locationStore: {},
    geocoding: {},
  };
}

function callHandler(noaa: ReturnType<typeof buildNoaaFake>) {
  const support = buildSupportFakes();
  return handleGetCurrentConditions(
    { ...US_COORDS },
    noaa as unknown as NOAAService,
    support.openMeteo as unknown as OpenMeteoService,
    support.ncei as unknown as NCEIService,
    support.locationStore as unknown as LocationStore,
    support.geocoding as unknown as GeocodingService
  );
}


const WARNING_TAIL = '— the station may have stopped reporting. Conditions may have changed substantially.';

describe('stale warning and Time line at an hour-band age', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function run(minutes: number): Promise<string> {
    const stations = buildStations([['KAAA', 'Alpha Field']]);
    const noaa = buildNoaaFake(stations, { KAAA: buildObservation('KAAA', minutesAgo(minutes)) });
    return textOf(await callHandler(noaa));
  }

  it.each([60, 61, 62])('says "1 hour" at %i minutes', async (minutes) => {
    const text = await run(minutes);
    expect(text).toContain(`⚠️ **This observation is 1 hour old** ${WARNING_TAIL}`);
    expect(text).toContain('(1 hour ago)');
    expect(text).not.toContain('1 hours');
  });

  it('says "1.1 hours" at 63 minutes', async () => {
    const text = await run(63);
    expect(text).toContain(`⚠️ **This observation is 1.1 hours old** ${WARNING_TAIL}`);
    expect(text).toContain('(1.1 hours ago)');
  });
});
