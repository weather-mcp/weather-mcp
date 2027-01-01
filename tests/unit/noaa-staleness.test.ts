/**
 * NOAA current-conditions staleness handling (F2/D2a–c).
 *
 * Exercises handleGetCurrentConditions with plain fake services (no HTTP) to
 * prove the fresher-station retry loop and its rendering:
 *   - D2a: the observation age always renders beside the timestamp
 *   - D2b: a stale-observation warning appears past staleWarningMinutes
 *   - D2c: a stale nearest station is passed over for a fresh neighbor, with
 *     a substitution note; fetch errors keep today's silent-skip behavior
 *   - the retry loop fetches at most maxStationAttempts observations
 *
 * Fake/fixture patterns follow tests/unit/current-conditions-global.test.ts.
 * The clock is pinned (Date only) so observation ages are deterministic.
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

const STALE_WARNING = '⚠️ **This observation is';
const SUBSTITUTION = '*Nearest station';

describe('NOAA current-conditions staleness (F2/D2)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders the age suffix with no warning or retry for a fresh observation', async () => {
    const stations = buildStations([['KAAA', 'Alpha Field'], ['KBBB', 'Bravo Field']]);
    const noaa = buildNoaaFake(stations, {
      KAAA: buildObservation('KAAA', minutesAgo(30)),
    });

    const text = textOf(await callHandler(noaa));

    expect(text).toContain('(30 minutes ago)');
    expect(text).toContain('**Station:** Alpha Field (KAAA), elevation 33ft');
    expect(text).not.toContain(STALE_WARNING);
    expect(text).not.toContain(SUBSTITUTION);
    expect(noaa.getLatestObservation).toHaveBeenCalledTimes(1);
  });

  it.each<[string, object, string | undefined, string]>([
    ['all of it', { geometry: { type: 'Point', coordinates: [US_COORDS.longitude, US_COORDS.latitude + 0.1] } }, undefined, 'Alpha Field (KAAA), 6.9 mi away, elevation 33ft'],
    ['no position', {}, undefined, 'Alpha Field (KAAA), elevation 33ft'],
    ['no name', { name: null }, undefined, 'KAAA, elevation 33ft'],
    ['no height', { elevation: null }, undefined, 'Alpha Field (KAAA)'],
    ['a height that is no number', { elevation: { unitCode: 'wmoUnit:m', value: 'x' } }, undefined, 'Alpha Field (KAAA)'],
    ['a report that names another station', {}, 'https://api.weather.gov/stations/KZZZ', 'https://api.weather.gov/stations/KZZZ'],
  ])('names the station from what the list gives: %s', async (_name, change, reported, line) => {
    const stations = buildStations([['KAAA', 'Alpha Field']]);
    const { geometry, ...properties } = change as { geometry?: unknown };
    Object.assign(stations.features[0].properties, properties);
    Object.assign(stations.features[0], geometry === undefined ? {} : { geometry });
    const report = buildObservation('KAAA', minutesAgo(30));
    if (reported !== undefined) Object.assign(report.properties, { station: reported });
    const text = textOf(await callHandler(buildNoaaFake(stations, { KAAA: report })));
    expect(text.split('\n')).toContain(`**Station:** ${line}`);
  });

  const url = (id: string): string => `https://api.weather.gov/stations/${id}`;
  const OPEN = 'not certain, because the report names two different stations';
  it.each<[string, object, string]>([
    ['the code alone', { station: undefined, stationId: 'KZZZ' }, 'KZZZ'],
    ['both', { station: url('KZZZ'), stationId: 'KZZZ' }, url('KZZZ')],
    ['two others', { station: url('KYYY'), stationId: 'KZZZ' }, OPEN],
    ['the code is another', { station: url('KAAA'), stationId: 'KZZZ' }, OPEN],
    ['the address is another', { station: url('KZZZ'), stationId: 'KAAA' }, OPEN],
  ])('a report of another station never gets the name of the one asked: %s', async (_name, names, line) => {
    const report = (id: string) => {
      const observation = buildObservation(id, minutesAgo(30));
      Object.assign(observation.properties, names);
      return observation;
    };
    const alone = textOf(await callHandler(buildNoaaFake(buildStations([['KAAA', 'Alpha Field']]), { KAAA: report('KAAA') })));
    expect(alone.split('\n')).toContain(`**Station:** ${line}`);
    expect(alone).not.toContain('Alpha Field');

    // The note beside a substitute says the same.
    const stations = buildStations([['KAAA', 'Alpha Field'], ['KBBB', 'Bravo Field']]);
    const second = textOf(await callHandler(buildNoaaFake(stations, { KAAA: 'error', KBBB: report('KBBB') })));
    const given = names as { station?: string; stationId: string };
    if (given.stationId !== 'KAAA' && given.station !== url('KAAA')) {
      expect(second).toContain(`*No report could be read from the nearest station (KAAA); showing a report of another station instead (${line}).*`);
    }
    expect(second).not.toContain('Bravo Field');

    // An old report of another station says nothing of when the nearest one reported.
    const old = report('KAAA');
    old.properties.timestamp = minutesAgo(3 * 24 * 60);
    const substituted = textOf(await callHandler(buildNoaaFake(stations, { KAAA: old, KBBB: buildObservation('KBBB', minutesAgo(20)) })));
    expect(substituted).toContain('*Nearest station (KAAA) has not reported recently; showing Bravo Field (KBBB) instead.*');
  });

  it('a code alone that is the one asked gets the whole line', async () => {
    const report = buildObservation('KAAA', minutesAgo(30));
    Object.assign(report.properties, { station: undefined, stationId: 'KAAA' });
    const text = textOf(await callHandler(buildNoaaFake(buildStations([['KAAA', 'Alpha Field']]), { KAAA: report })));
    expect(text).toContain('**Station:** Alpha Field (KAAA), elevation 33ft');
  });

  it('substitutes a fresh second station for a stale nearest one, with the D2c note', async () => {
    const stations = buildStations([['KAAA', 'Alpha Field'], ['KBBB', 'Bravo Field']]);
    const noaa = buildNoaaFake(stations, {
      KAAA: buildObservation('KAAA', minutesAgo(2 * 24 * 60)), // 2 days old
      KBBB: buildObservation('KBBB', minutesAgo(20)),
    });

    const text = textOf(await callHandler(noaa));

    // Second station's data, with its (fresh) age.
    expect(text).toContain('**Station:** Bravo Field (KBBB), elevation 33ft');
    expect(text).toContain('(20 minutes ago)');
    // Substitution note names the stale nearest station, its last report time,
    // and the substituted station.
    expect(text).toMatch(
      /\*Nearest station \(KAAA\) has not reported since .+; showing Bravo Field \(KBBB\) instead\.\*/
    );
    // Fresh data means no stale warning.
    expect(text).not.toContain(STALE_WARNING);
    expect(noaa.getLatestObservation).toHaveBeenCalledTimes(2);
  });

  it('falls back to the nearest station with the D2b warning when every station is stale', async () => {
    const stations = buildStations([
      ['KAAA', 'Alpha Field'],
      ['KBBB', 'Bravo Field'],
      ['KCCC', 'Charlie Field'],
    ]);
    const noaa = buildNoaaFake(stations, {
      KAAA: buildObservation('KAAA', minutesAgo(2 * 24 * 60)), // 2 days
      KBBB: buildObservation('KBBB', minutesAgo(3 * 24 * 60)), // 3 days
      KCCC: buildObservation('KCCC', minutesAgo(4 * 24 * 60)), // 4 days
    });

    const text = textOf(await callHandler(noaa));

    // Nearest station's (stale) data with age and warning — no substitution.
    expect(text).toContain('**Station:** Alpha Field (KAAA), elevation 33ft');
    expect(text).toContain('(2 days ago)');
    expect(text).toContain(
      '⚠️ **This observation is 2 days old** — the station may have stopped reporting. Conditions may have changed substantially.'
    );
    expect(text).not.toContain(SUBSTITUTION);
    expect(noaa.getLatestObservation).toHaveBeenCalledTimes(3);
  });

  it('fetches at most maxStationAttempts observations across five stale stations', async () => {
    const stations = buildStations([
      ['KAAA', 'Alpha Field'],
      ['KBBB', 'Bravo Field'],
      ['KCCC', 'Charlie Field'],
      ['KDDD', 'Delta Field'],
      ['KEEE', 'Echo Field'],
    ]);
    const observations: Record<string, ObservationResponse> = {};
    for (const id of ['KAAA', 'KBBB', 'KCCC', 'KDDD', 'KEEE']) {
      observations[id] = buildObservation(id, minutesAgo(3 * 24 * 60));
    }
    const noaa = buildNoaaFake(stations, observations);

    await callHandler(noaa);

    expect(noaa.getLatestObservation).toHaveBeenCalledTimes(3);
  });

  it('skips a nearest station whose fetch errors, and a note says it could not be read', async () => {
    const stations = buildStations([['KAAA', 'Alpha Field'], ['KBBB', 'Bravo Field']]);
    const noaa = buildNoaaFake(stations, {
      KAAA: 'error',
      KBBB: buildObservation('KBBB', minutesAgo(20)),
    });

    const text = textOf(await callHandler(noaa));

    expect(text).toContain('**Station:** Bravo Field (KBBB), elevation 33ft');
    expect(text).toContain('(20 minutes ago)');
    expect(text.split('\n')).toContain(
      '*No report could be read from the nearest station (KAAA); showing Bravo Field (KBBB) instead.*'
    );
    // No staleness was observed, so neither staleness sentence and no warning.
    expect(text).not.toContain(SUBSTITUTION);
    expect(text).not.toContain(STALE_WARNING);
    expect(noaa.getLatestObservation).toHaveBeenCalledTimes(2);
  });

  it('degrades the D2c note to "recently" when the nearest station errors and a later stale one is skipped', async () => {
    const stations = buildStations([
      ['KAAA', 'Alpha Field'],
      ['KBBB', 'Bravo Field'],
      ['KCCC', 'Charlie Field'],
    ]);
    const noaa = buildNoaaFake(stations, {
      KAAA: 'error',
      KBBB: buildObservation('KBBB', minutesAgo(3 * 24 * 60)), // stale
      KCCC: buildObservation('KCCC', minutesAgo(15)), // fresh
    });

    const text = textOf(await callHandler(noaa));

    expect(text).toContain('**Station:** Charlie Field (KCCC), elevation 33ft');
    expect(text).toContain(
      '*Nearest station (KAAA) has not reported recently; showing Charlie Field (KCCC) instead.*'
    );
    expect(text).not.toContain(STALE_WARNING);
  });

  it('throws today\'s terminal error when every station fetch fails', async () => {
    const stations = buildStations([['KAAA', 'Alpha Field'], ['KBBB', 'Bravo Field']]);
    const noaa = buildNoaaFake(stations, { KAAA: 'error', KBBB: 'error' });

    await expect(callHandler(noaa)).rejects.toThrow(
      'Unable to retrieve current conditions from nearby stations.'
    );
  });
});
