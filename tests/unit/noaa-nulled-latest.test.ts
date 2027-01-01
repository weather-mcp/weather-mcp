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
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { formatInTimezoneWithZone } from '../../src/utils/timezone.js';
import { textOf } from '../helpers/toolResult.js';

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

    expect(text).toContain('**Station:** Bravo Field (KBBB), elevation 33ft');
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

/** The note, whole, as the user reads it. */
const NO_CORE_NOTE =
  'ℹ️ **This station observation has no readable temperature, dew point, wind speed or barometric pressure.** For an airport report, call get_current_conditions with source "metar".';

type CoreField = 'temperature' | 'dewpoint' | 'windSpeed' | 'barometricPressure';

function noteLineCount(text: string): number {
  return text.split('\n').filter(line => line === NO_CORE_NOTE).length;
}

function callHandlerWith(noaa: ReturnType<typeof buildNoaaFake>, extra: Record<string, unknown>) {
  const support = buildSupportFakes();
  return handleGetCurrentConditions(
    { ...US_COORDS, ...extra },
    noaa as unknown as NOAAService,
    support.openMeteo as unknown as OpenMeteoService,
    support.ncei as unknown as NCEIService,
    support.locationStore as unknown as LocationStore,
    support.geocoding as unknown as GeocodingService
  );
}

/** A nulled body with no visibility, so nothing prints after the note but the rule. */
function buildNulledNoVisibility(stationId: string, timestamp: string): ObservationResponse {
  const obs = buildNulledObservation(stationId, timestamp);
  (obs.properties as unknown as Record<string, unknown>).visibility = { unitCode: 'wmoUnit:m', value: null };
  return obs;
}

describe('NOAA current conditions: note for an empty core', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const nulledAt = minutesAgo(5);
  const timeLine = (): string =>
    `**Time:** ${formatInTimezoneWithZone(nulledAt, 'America/New_York', 'medium', '12h')} (5 minutes ago)`;

  const rejectedList = (): ReturnType<typeof buildNoaaFake> =>
    buildNoaaFake(ONE_STATION, { KAAA: buildNulledObservation('KAAA', nulledAt) }, { KAAA: 'error' });
  const emptyList = (): ReturnType<typeof buildNoaaFake> =>
    buildNoaaFake(ONE_STATION, { KAAA: buildNulledObservation('KAAA', nulledAt) }, { KAAA: listOf() });
  const allNulledList = (): ReturnType<typeof buildNoaaFake> =>
    buildNoaaFake(
      ONE_STATION,
      { KAAA: buildNulledObservation('KAAA', nulledAt) },
      { KAAA: listOf(buildNulledObservation('KAAA', minutesAgo(65))) }
    );

  it('prints the note once for a rejected, empty or all-nulled list', async () => {
    for (const make of [rejectedList, emptyList, allNulledList]) {
      const text = textOf(await callHandler(make()));
      expect(noteLineCount(text)).toBe(1);
    }
  });

  it('pins the whole header, both blank lines around the note, with a visibility line after', async () => {
    const text = textOf(await callHandler(rejectedList()));

    expect(text).toBe(
      [
        '# Current Weather Conditions',
        '',
        '**Station:** Alpha Field (KAAA), elevation 33ft',
        timeLine(),
        '',
        NO_CORE_NOTE,
        '',
        '**Visibility:** 10.0 miles (clear)',
        '',
        '---',
        '*Data source: NOAA National Weather Service*',
        '',
      ].join('\n')
    );
  });

  it('keeps one blank line after the note when no reading follows it', async () => {
    const noaa = buildNoaaFake(
      ONE_STATION,
      { KAAA: buildNulledNoVisibility('KAAA', nulledAt) },
      { KAAA: 'error' }
    );
    const text = textOf(await callHandler(noaa));

    expect(text).toContain(`\n${NO_CORE_NOTE}\n\n---\n`);
    expect(text).not.toContain(`${NO_CORE_NOTE}\n\n\n`);
    expect(noteLineCount(text)).toBe(1);

    // A section can follow the note directly too, not only the rule.
    const withRain = buildNulledNoVisibility('KAAA', nulledAt);
    (withRain.properties as unknown as Record<string, unknown>).precipitationLastHour = {
      unitCode: 'wmoUnit:mm',
      value: 2.5,
    };
    const rainText = textOf(
      await callHandler(buildNoaaFake(ONE_STATION, { KAAA: withRain }, { KAAA: 'error' }))
    );
    expect(rainText).toContain(`\n${NO_CORE_NOTE}\n\n## `);
  });

  it('keeps one blank line after the note on rain or snow too, when no reading follows it', async () => {
    const silent = buildNulledNoVisibility('KAAA', nulledAt);
    Object.assign(silent.properties, { textDescription: '', presentWeather: [], rawMessage: '' });
    const text = textOf(await callHandler(buildNoaaFake(ONE_STATION, { KAAA: silent }, { KAAA: 'error' })));
    expect(text).toContain(
      `\n${NO_CORE_NOTE}\n\n**Rain or snow:** not in the report of this station. This does not mean that it is dry.\n\n---\n`
    );
  });

  it('prints no note when a usable list entry replaces the nulled body', async () => {
    const noaa = buildNoaaFake(
      ONE_STATION,
      { KAAA: buildNulledObservation('KAAA', nulledAt) },
      { KAAA: listOf(buildObservation('KAAA', minutesAgo(40), { tempC: 25, windKmh: 18 })) }
    );
    const text = textOf(await callHandler(noaa));

    expect(noaa.getObservations).toHaveBeenCalledTimes(1);
    expect(text).toContain('**Temperature:**');
    expect(noteLineCount(text)).toBe(0);
    expect(text).not.toContain('no readable temperature, dew point');
  });

  it('prints no note for a normal latest', async () => {
    const noaa = buildNoaaFake(
      ONE_STATION,
      { KAAA: buildObservation('KAAA', minutesAgo(30), { tempC: 20, windKmh: 10 }) },
      {}
    );
    const text = textOf(await callHandler(noaa));

    expect(noteLineCount(text)).toBe(0);
    expect(text).not.toContain('no readable temperature, dew point');
  });

  const CORE_FIELDS: Array<[CoreField, string]> = [
    ['temperature', 'wmoUnit:degC'],
    ['dewpoint', 'wmoUnit:degC'],
    ['windSpeed', 'wmoUnit:km_h-1'],
    ['barometricPressure', 'wmoUnit:Pa'],
  ];

  it.each(CORE_FIELDS)('prints no note when only %s is non-null, and its value is 0', async (field, unitCode) => {
    const obs = buildNulledObservation('KAAA', nulledAt);
    (obs.properties as unknown as Record<string, unknown>)[field] = { unitCode, value: 0 };
    const noaa = buildNoaaFake(ONE_STATION, { KAAA: obs });
    const text = textOf(await callHandler(noaa));

    expect(noteLineCount(text)).toBe(0);
    expect(text).not.toContain('no readable temperature, dew point');
  });

  it('prints the note once, after the no-readable-time warning, for an undated pick', async () => {
    // A zone-free stamp is not an instant (G162): the pick is undated.
    const noaa = buildNoaaFake(
      ONE_STATION,
      { KAAA: buildNulledObservation('KAAA', '2026-08-13T11:55:00') },
      { KAAA: 'error' }
    );
    const text = textOf(await callHandler(noaa));
    const lines = text.split('\n');
    const warning = lines.findIndex(line => line.includes('**This observation has no readable time**'));
    const note = lines.indexOf(NO_CORE_NOTE);

    expect(noteLineCount(text)).toBe(1);
    expect(warning).toBeGreaterThan(-1);
    expect(note).toBeGreaterThan(warning);
    expect(lines[warning + 1]).toBe('');
    expect(lines[note - 1]).toBe('');
    expect(lines[note + 1]).toBe('');
  });

  it('puts the substitution note first and this note second, each its own paragraph', async () => {
    const stations = buildStations([['KAAA', 'Alpha Field'], ['KBBB', 'Bravo Field']]);
    const noaa = buildNoaaFake(
      stations,
      {
        // Nearest: stale, with readings (becomes the fallback candidate).
        KAAA: buildObservation('KAAA', minutesAgo(600), { tempC: 25, windKmh: 18 }),
        // Next: fresh and nulled.
        KBBB: buildNulledObservation('KBBB', minutesAgo(5)),
      },
      { KBBB: 'error' }
    );
    const text = textOf(await callHandler(noaa));
    const lines = text.split('\n');
    const sub = lines.findIndex(line => line.startsWith('*Nearest station (KAAA)'));
    const note = lines.indexOf(NO_CORE_NOTE);

    expect(sub).toBeGreaterThan(-1);
    expect(noteLineCount(text)).toBe(1);
    expect(note).toBe(sub + 2);
    expect(lines[sub + 1]).toBe('');
    expect(lines[note + 1]).toBe('');
    expect(lines[note + 2]).not.toBe('');
  });

  it('prints the note once through get_weather_summary', async () => {
    const noaa = rejectedList();
    const support = buildSupportFakes();
    const result = await handleGetWeatherSummary(
      { ...US_COORDS, include: ['current'] },
      noaa as unknown as NOAAService,
      support.openMeteo as unknown as OpenMeteoService,
      support.ncei as unknown as NCEIService,
      support.locationStore as unknown as LocationStore,
      support.geocoding as unknown as GeocodingService
    );
    const text = textOf(result);

    expect(noteLineCount(text)).toBe(1);
  });

  it('prints the same note line in metric', async () => {
    const text = textOf(await callHandlerWith(rejectedList(), { units: 'metric' }));

    expect(noteLineCount(text)).toBe(1);
  });
});
