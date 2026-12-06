/**
 * NOAA current conditions when `observations/latest` answers 200 with every
 * core field null (temperature, dewpoint, wind speed, pressure).
 *
 * The station walk then reads the station's recent observation list once and
 * renders its newest usable entry, under that entry's own timestamp and age.
 * A failed, empty or all-nulled list keeps the nulled body: today's answer.
 * A non-nulled `latest` makes no list request.
 *
 * Fake/fixture patterns follow tests/unit/noaa-staleness.test.ts (copied, not
 * imported). The clock is pinned (Date only) so ages are deterministic.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { DisplayThresholds } from '../../src/config/displayThresholds.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type {
  ObservationCollectionResponse,
  ObservationResponse,
  StationCollectionResponse,
} from '../../src/types/noaa.js';

/** Washington, DC — inside the US routing boxes, so auto routes to NOAA. */
const US_COORDS = { latitude: 38.8951, longitude: -77.0364 };

/** Pinned "now" for deterministic observation ages. */
const NOW = new Date('2026-08-13T12:00:00Z');

function minutesAgo(minutes: number): string {
  return new Date(NOW.getTime() - minutes * 60_000).toISOString();
}

interface Reading {
  tempC: number;
  windKmh: number;
}

function buildObservation(stationId: string, timestamp: string, reading: Reading): ObservationResponse {
  return {
    properties: {
      '@id': `https://api.weather.gov/stations/${stationId}/observations/${timestamp}`,
      '@type': 'wx:ObservationStation',
      elevation: { unitCode: 'wmoUnit:m', value: 10 },
      station: `https://api.weather.gov/stations/${stationId}`,
      timestamp,
      textDescription: 'Sunny',
      temperature: { unitCode: 'wmoUnit:degC', value: reading.tempC },
      dewpoint: { unitCode: 'wmoUnit:degC', value: 10 },
      windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 270 },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: reading.windKmh },
      barometricPressure: { unitCode: 'wmoUnit:Pa', value: 101500 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 },
    },
  } as unknown as ObservationResponse;
}

/** The live failure shape: a 200 body with a timestamp and every core value null. */
function buildNulledObservation(stationId: string, timestamp: string): ObservationResponse {
  return {
    properties: {
      '@id': `https://api.weather.gov/stations/${stationId}/observations/${timestamp}`,
      '@type': 'wx:ObservationStation',
      elevation: { unitCode: 'wmoUnit:m', value: 10 },
      station: `https://api.weather.gov/stations/${stationId}`,
      timestamp,
      textDescription: '',
      temperature: { unitCode: 'wmoUnit:degC', value: null },
      dewpoint: { unitCode: 'wmoUnit:degC', value: null },
      windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: null },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: null },
      windGust: { unitCode: 'wmoUnit:km_h-1', value: null },
      barometricPressure: { unitCode: 'wmoUnit:Pa', value: null },
      seaLevelPressure: { unitCode: 'wmoUnit:Pa', value: null },
      visibility: { unitCode: 'wmoUnit:m', value: 16090 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: null },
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

function listOf(...features: ObservationResponse[]): ObservationCollectionResponse {
  return { type: 'FeatureCollection', features };
}

type ListEntry = ObservationCollectionResponse | 'error';

/**
 * NOAA fake. `latest` maps station id -> observation or 'error'; `lists`
 * maps station id -> observation list or 'error'. With `lists` omitted the
 * fake has no getObservations at all.
 */
function buildNoaaFake(
  stations: StationCollectionResponse,
  latest: Record<string, ObservationResponse | 'error'>,
  lists?: Record<string, ListEntry>
) {
  const fake: Record<string, ReturnType<typeof vi.fn>> = {
    getStations: vi.fn().mockResolvedValue(stations),
    getLatestObservation: vi.fn().mockImplementation((stationId: string) => {
      const entry = latest[stationId];
      if (entry === undefined || entry === 'error') {
        return Promise.reject(new Error(`fetch failed for ${stationId}`));
      }
      return Promise.resolve(entry);
    }),
    getGridpointDataByCoordinates: vi.fn().mockResolvedValue({ properties: {} }),
  };
  if (lists) {
    fake.getObservations = vi.fn().mockImplementation((stationId: string) => {
      const entry = lists[stationId];
      if (entry === undefined || entry === 'error') {
        return Promise.reject(new Error(`list failed for ${stationId}`));
      }
      return Promise.resolve(entry);
    });
  }
  return fake;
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

function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content.map(b => b.text).join('\n');
}

const ONE_STATION = buildStations([['KAAA', 'Alpha Field']]);

/** Today's nulled render: a fake with no getObservations at all. */
async function renderWithNoList(nulledAt: string): Promise<string> {
  const noaa = buildNoaaFake(ONE_STATION, { KAAA: buildNulledObservation('KAAA', nulledAt) });
  return textOf(await callHandler(noaa));
}

describe('NOAA current conditions with a nulled latest observation', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders the newest usable list entry under its own timestamp and age', async () => {
    const noaa = buildNoaaFake(
      ONE_STATION,
      { KAAA: buildNulledObservation('KAAA', minutesAgo(5)) },
      { KAAA: listOf(buildObservation('KAAA', minutesAgo(40), { tempC: 25, windKmh: 18 })) }
    );

    const text = textOf(await callHandler(noaa));

    expect(text).toContain('**Temperature:** 77°F');
    expect(text).toMatch(/\*\*Wind:\*\*.*11 mph/);
    // The list entry's timestamp (11:20 UTC = 7:20 AM EDT) and its real age,
    // never the nulled body's fresher 5 minutes.
    expect(text).toMatch(/\*\*Time:\*\* .*7:20.*\(40 minutes ago\)/);
    expect(text).not.toContain('(5 minutes ago)');
    expect(noaa.getObservations).toHaveBeenCalledTimes(1);
    expect(noaa.getObservations).toHaveBeenCalledWith('KAAA', undefined, undefined, 3);
    expect(noaa.getLatestObservation).toHaveBeenCalledTimes(1);
  });

  it('keeps today\'s nulled render when the list request rejects', async () => {
    const nulledAt = minutesAgo(5);
    const baseline = await renderWithNoList(nulledAt);
    const noaa = buildNoaaFake(
      ONE_STATION,
      { KAAA: buildNulledObservation('KAAA', nulledAt) },
      { KAAA: 'error' }
    );

    const text = textOf(await callHandler(noaa));

    expect(text).toBe(baseline);
    expect(text).not.toContain('**Temperature:**');
    expect(text).toContain('(5 minutes ago)');
    expect(noaa.getObservations).toHaveBeenCalledTimes(1);
  });

  it('keeps today\'s nulled render when every list entry is nulled or the list is empty', async () => {
    const nulledAt = minutesAgo(5);
    const baseline = await renderWithNoList(nulledAt);

    const allNulled = buildNoaaFake(
      ONE_STATION,
      { KAAA: buildNulledObservation('KAAA', nulledAt) },
      {
        KAAA: listOf(
          buildNulledObservation('KAAA', minutesAgo(5)),
          buildNulledObservation('KAAA', minutesAgo(65)),
          buildNulledObservation('KAAA', minutesAgo(125))
        ),
      }
    );
    expect(textOf(await callHandler(allNulled))).toBe(baseline);

    const empty = buildNoaaFake(
      ONE_STATION,
      { KAAA: buildNulledObservation('KAAA', nulledAt) },
      { KAAA: listOf() }
    );
    expect(textOf(await callHandler(empty))).toBe(baseline);
  });

  it('makes no list request when latest carries a reading', async () => {
    const noaa = buildNoaaFake(
      ONE_STATION,
      { KAAA: buildObservation('KAAA', minutesAgo(30), { tempC: 20, windKmh: 10 }) },
      { KAAA: listOf(buildObservation('KAAA', minutesAgo(90), { tempC: 30, windKmh: 40 })) }
    );

    const text = textOf(await callHandler(noaa));

    expect(text).toContain('**Temperature:** 68°F');
    expect(text).toContain('(30 minutes ago)');
    expect(noaa.getObservations).toHaveBeenCalledTimes(0);
  });

  it('walks past a substituted entry that is stale and names its timestamp in the note', async () => {
    const { staleAcceptanceMinutes } = DisplayThresholds.currentConditions;
    const staleAge = staleAcceptanceMinutes + 120; // 480 min: 04:00 UTC = 12:00 AM EDT
    const stations = buildStations([['KAAA', 'Alpha Field'], ['KBBB', 'Bravo Field']]);
    const noaa = buildNoaaFake(
      stations,
      {
        KAAA: buildNulledObservation('KAAA', minutesAgo(5)),
        KBBB: buildObservation('KBBB', minutesAgo(20), { tempC: 18, windKmh: 12 }),
      },
      { KAAA: listOf(buildObservation('KAAA', minutesAgo(staleAge), { tempC: 25, windKmh: 18 })) }
    );

    const text = textOf(await callHandler(noaa));

    expect(text).toContain('**Station:** https://api.weather.gov/stations/KBBB');
    expect(text).toContain('(20 minutes ago)');
    expect(text).toContain('**Temperature:** 64°F');
    expect(text).toMatch(
      /\*Nearest station \(KAAA\) has not reported since [^;]*12:00[^;]*; showing Bravo Field \(KBBB\) instead\.\*/
    );
    // Not the nulled body's 7:55 AM.
    expect(text).not.toMatch(/has not reported since [^;]*7:55/);
    expect(noaa.getLatestObservation).toHaveBeenCalledTimes(2);
    // Only the nulled station's list was read.
    expect(noaa.getObservations).toHaveBeenCalledTimes(1);
    expect(noaa.getObservations).toHaveBeenCalledWith('KAAA', undefined, undefined, 3);
  });

  it('takes the first usable entry in list order (newest first)', async () => {
    const noaa = buildNoaaFake(
      ONE_STATION,
      { KAAA: buildNulledObservation('KAAA', minutesAgo(5)) },
      {
        KAAA: listOf(
          buildNulledObservation('KAAA', minutesAgo(10)),
          buildObservation('KAAA', minutesAgo(30), { tempC: 21, windKmh: 10 }),
          buildObservation('KAAA', minutesAgo(90), { tempC: 15, windKmh: 30 })
        ),
      }
    );

    const text = textOf(await callHandler(noaa));

    expect(text).toContain('**Temperature:** 70°F');
    expect(text).toContain('(30 minutes ago)');
    expect(text).not.toContain('59°F');
  });
});
