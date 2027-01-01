/**
 * NOAA current conditions when the station shown is not the nearest one.
 *
 * Each substitution note gives the distance of the station shown, and a nearest
 * station that gave nothing to show has a note of its own. The walk has no
 * distance limit, and the stations it requests are pinned here as literals.
 *
 * Fixture builders follow tests/unit/noaa-empty-core-station-walk.test.ts
 * (copied, not imported). The clock is pinned (Date only).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { StationCollectionResponse } from '../../src/types/noaa.js';
import { formatInTimezoneWithZone } from '../../src/utils/timezone.js';
import { textOf } from '../helpers/toolResult.js';

/** Washington, DC: inside the US routing boxes, so auto routes to NOAA. */
const US_COORDS = { latitude: 38.8951, longitude: -77.0364 };

/** Pinned "now" for deterministic observation ages. */
const NOW = new Date('2026-08-13T12:00:00Z');

function minutesAgo(minutes: number): string {
  return new Date(NOW.getTime() - minutes * 60_000).toISOString();
}

/** One degree of latitude on the 6371 km sphere that the distance helper uses. */
const KM_PER_DEGREE = (6371 * Math.PI) / 180;

/** A GeoJSON position `km` due north of the requested point. */
function north(km: number): { type: string; coordinates: unknown } {
  return { type: 'Point', coordinates: [US_COORDS.longitude, US_COORDS.latitude + km / KM_PER_DEGREE] };
}

function quantity(unitCode: string, value: number | null) {
  return { unitCode: `wmoUnit:${unitCode}`, value };
}

/** A report with readings. An empty `timestamp` makes it undated. */
function buildObservation(stationId: string, timestamp: string): unknown {
  return {
    properties: {
      station: `https://api.weather.gov/stations/${stationId}`,
      timestamp,
      textDescription: 'Sunny',
      temperature: quantity('degC', 18),
      dewpoint: quantity('degC', 10),
      windDirection: quantity('degree_(angle)', 270),
      windSpeed: quantity('km_h-1', 10),
      barometricPressure: quantity('Pa', 101500),
      relativeHumidity: quantity('percent', 50),
    },
  };
}

/** A report with every core value null. An empty `timestamp` makes it undated. */
function buildEmpty(stationId: string, timestamp: string): unknown {
  return {
    properties: {
      station: `https://api.weather.gov/stations/${stationId}`,
      timestamp,
      textDescription: '',
      temperature: quantity('degC', null),
      dewpoint: quantity('degC', null),
      windSpeed: quantity('km_h-1', null),
      barometricPressure: quantity('Pa', null),
      visibility: quantity('m', 16090),
    },
  };
}

interface StationFixture {
  id: string;
  /** `undefined` leaves the name out. */
  name?: string;
  /** `undefined` leaves the position out. */
  geometry?: unknown;
  /** Left out: the request fails. Any other value, `null` included, is the body. */
  latest?: unknown;
  /** Left out: an empty list. */
  list?: unknown[];
}

const FRESH = minutesAgo(20);
const STALE = minutesAgo(480);

/** The nearest station. It has no `latest`, so its request fails. */
const ALPHA: StationFixture = { id: 'KAAA', name: 'Alpha Field', geometry: north(5) };
/** 12 km = 7.5 mi from the requested point. */
const BRAVO: StationFixture = {
  id: 'KBBB', name: 'Bravo Field', geometry: north(12), latest: buildObservation('KBBB', FRESH),
};
/** 20 km = 12.4 mi from the requested point. */
const CHARLIE: StationFixture = {
  id: 'KCCC', name: 'Charlie Field', geometry: north(20), latest: buildObservation('KCCC', FRESH),
};

const staleAlpha: StationFixture = { ...ALPHA, latest: buildObservation('KAAA', STALE) };
const undatedAlpha: StationFixture = { ...ALPHA, latest: buildObservation('KAAA', '') };
const staleBravo: StationFixture = { ...BRAVO, latest: buildObservation('KBBB', STALE) };
const undatedBravo: StationFixture = { ...BRAVO, latest: buildObservation('KBBB', '') };
const emptyBravo: StationFixture = { ...BRAVO, latest: buildEmpty('KBBB', minutesAgo(5)) };

function buildNoaaFake(fixtures: StationFixture[]) {
  const stations = {
    type: 'FeatureCollection',
    features: fixtures.map(({ id, name, geometry }) => ({
      geometry,
      properties: { stationIdentifier: id, name, timeZone: 'America/New_York' },
    })),
  } as unknown as StationCollectionResponse;
  const find = (id: string): StationFixture | undefined => fixtures.find(fixture => fixture.id === id);
  /** Every read, in request order. */
  const trace: string[] = [];
  return {
    trace,
    getStations: vi.fn().mockResolvedValue(stations),
    getLatestObservation: vi.fn((id: string): Promise<unknown> => {
      trace.push(`${id} latest`);
      const latest = find(id)?.latest;
      return latest === undefined
        ? Promise.reject(new Error(`fetch failed for ${id}`))
        : Promise.resolve(latest);
    }),
    getObservations: vi.fn((id: string): Promise<unknown> => {
      trace.push(`${id} list`);
      return Promise.resolve({ type: 'FeatureCollection', features: find(id)?.list ?? [] });
    }),
    getGridpointDataByCoordinates: vi.fn().mockResolvedValue({ properties: {} }),
  };
}

async function render(
  fixtures: StationFixture[],
  extra: Record<string, unknown> = {},
  handler: typeof handleGetCurrentConditions | typeof handleGetWeatherSummary = handleGetCurrentConditions
): Promise<{ text: string; trace: string[] }> {
  const noaa = buildNoaaFake(fixtures);
  const openMeteo = { getCurrentConditions: vi.fn(), getWeatherDescription: vi.fn() };
  const text = textOf(
    await handler(
      { ...US_COORDS, ...extra },
      noaa as unknown as NOAAService,
      openMeteo as unknown as OpenMeteoService,
      { isAvailable: () => false } as unknown as NCEIService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService
    )
  );
  return { text, trace: noaa.trace };
}

/** Every line that names a station substitution, whole. */
const substitutionLines = (text: string): string[] =>
  text.split('\n').filter(line => line.includes('; showing '));

/** The paragraphs between the `**Time:**` line and the first reading, whole. */
function headParagraphs(text: string): string[] {
  const rest = text.split('\n\n').slice(2);
  const end = rest.findIndex(paragraph => !/^(\*[^*]|⚠️|ℹ️)/u.test(paragraph));
  return rest.slice(0, end);
}

/** The code of the station whose reading is shown; its whole line is held in `noaa-staleness.test.ts`. */
const stationLine = (text: string): string | undefined =>
  /^\*\*Station:\*\* .+ \(([A-Z0-9]+)\)(?:, .+)?$/m.exec(text)?.[1];
const shows = (id: string): string => id;

const METRIC = { units: 'metric' };
const staleSince = (timeFormat: '12h' | '24h'): string =>
  formatInTimezoneWithZone(STALE, 'America/New_York', 'medium', timeFormat);

const UNREADABLE_BRAVO =
  '*No report could be read from the nearest station (KAAA); showing Bravo Field (KBBB), 7.5 mi from the requested point, instead.*';
const UNREADABLE_CHARLIE =
  '*No report could be read from the nearest station (KAAA); showing Charlie Field (KCCC), 12.4 mi from the requested point, instead.*';
const UNDATED_BRAVO =
  '*Nearest station (KAAA) gave no readable observation time; showing Bravo Field (KBBB), 7.5 mi from the requested point, instead.*';
const STALE_WARNING =
  '⚠️ **This observation is 8 hours old** — the station may have stopped reporting. Conditions may have changed substantially.';
const UNDATED_WARNING =
  '⚠️ **This observation has no readable time**, so its age is unknown. It may be old.';
const NO_CORE_NOTE =
  'ℹ️ **This station observation has no readable temperature, dew point, wind speed or barometric pressure.** For an airport report, call get_current_conditions with source "metar".';

describe('NOAA substitute station: the note and its distance', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives the distance when the nearest is stale, in miles and in kilometres (case 1)', async () => {
    const { text, trace } = await render([staleAlpha, BRAVO]);
    expect(stationLine(text)).toBe(shows('KBBB'));
    expect(headParagraphs(text)).toEqual([
      `*Nearest station (KAAA) has not reported since ${staleSince('12h')}; showing Bravo Field (KBBB), 7.5 mi from the requested point, instead.*`,
    ]);
    expect(substitutionLines(text)).toHaveLength(1);
    expect(trace).toEqual(['KAAA latest', 'KBBB latest']);

    const metric = await render([staleAlpha, BRAVO], { ...METRIC, time_format: '24h' });
    expect(substitutionLines(metric.text)).toEqual([
      `*Nearest station (KAAA) has not reported since ${staleSince('24h')}; showing Bravo Field (KBBB), 12.0 km from the requested point, instead.*`,
    ]);
  });

  it('gives the distance when the nearest is undated, in miles and in kilometres (case 2)', async () => {
    const { text } = await render([undatedAlpha, BRAVO]);
    expect(stationLine(text)).toBe(shows('KBBB'));
    expect(headParagraphs(text)).toEqual([UNDATED_BRAVO]);

    const metric = await render([undatedAlpha, BRAVO], METRIC);
    expect(substitutionLines(metric.text)).toEqual([
      '*Nearest station (KAAA) gave no readable observation time; showing Bravo Field (KBBB), 12.0 km from the requested point, instead.*',
    ]);
  });

  it('puts the stale warning below the note when the substitute is stale (case 2)', async () => {
    const { text } = await render([undatedAlpha, staleBravo]);
    expect(stationLine(text)).toBe(shows('KBBB'));
    expect(headParagraphs(text)).toEqual([UNDATED_BRAVO, STALE_WARNING]);
  });

  it('keeps the "recently" sentence when the nearest fails and the second is stale (case 3)', async () => {
    const { text, trace } = await render([ALPHA, staleBravo, CHARLIE]);
    expect(stationLine(text)).toBe(shows('KCCC'));
    expect(headParagraphs(text)).toEqual([
      '*Nearest station (KAAA) has not reported recently; showing Charlie Field (KCCC), 12.4 mi from the requested point, instead.*',
    ]);
    expect(trace).toEqual(['KAAA latest', 'KBBB latest', 'KCCC latest']);
  });

  describe('a nearest station whose request fails (case 4)', () => {
    it.each<[string, StationFixture, string[], string[]]>([
      ['fresh', BRAVO, [], ['KAAA latest', 'KBBB latest']],
      ['stale', staleBravo, [STALE_WARNING], ['KAAA latest', 'KBBB latest']],
      ['undated', undatedBravo, [UNDATED_WARNING], ['KAAA latest', 'KBBB latest', 'KBBB list']],
      ['empty', emptyBravo, [NO_CORE_NOTE], ['KAAA latest', 'KBBB latest', 'KBBB list']],
    ])('has a note above a %s report', async (_label, second, below, requests) => {
      const { text, trace } = await render([ALPHA, second]);
      expect(stationLine(text)).toBe(shows('KBBB'));
      expect(headParagraphs(text)).toEqual([UNREADABLE_BRAVO, ...below]);
      expect(substitutionLines(text)).toEqual([UNREADABLE_BRAVO]);
      expect(trace).toEqual(requests);
    });

    it('gives the distance in kilometres', async () => {
      const { text } = await render([ALPHA, BRAVO], METRIC);
      expect(substitutionLines(text)).toEqual([
        '*No report could be read from the nearest station (KAAA); showing Bravo Field (KBBB), 12.0 km from the requested point, instead.*',
      ]);
    });
  });

  describe('upstream names and identifiers in a note', () => {
    it('are cleaned to one line, and the requests keep the raw identifiers', async () => {
      const { text, trace } = await render([
        { ...ALPHA, id: 'KA\u202eAA' },
        { ...BRAVO, id: 'KB\u202eBB', name: 'Bravo\n\n# Field', latest: buildObservation('KB\u202eBB', FRESH) },
      ]);
      expect(headParagraphs(text)).toEqual([
        '*No report could be read from the nearest station (KA AA); showing Bravo # Field (KB BB), 7.5 mi from the requested point, instead.*',
      ]);
      expect(trace).toEqual(['KA\u202eAA latest', 'KB\u202eBB latest']);
    });

    it('are cleaned for a held station too', async () => {
      const { text } = await render([ALPHA, { ...emptyBravo, id: 'KB\u202eBB' }, CHARLIE]);
      expect(substitutionLines(text)).toEqual([
        '*A nearer station (KB BB) gave no temperature, dew point, wind speed or pressure; showing Charlie Field (KCCC), 12.4 mi from the requested point, instead.*',
      ]);
    });

    it('show the identifier alone when the name is absent', async () => {
      const { text } = await render([ALPHA, { ...BRAVO, name: undefined }]);
      expect(substitutionLines(text)).toEqual([
        '*No report could be read from the nearest station (KAAA); showing KBBB, 7.5 mi from the requested point, instead.*',
      ]);
    });
  });

  it.each<[string, unknown]>([
    ['{}', {}],
    ['null', null],
    ['properties null', { properties: null }],
    ['properties an array', { properties: [] }],
  ])('has the same note when the nearest body is %s (case 5)', async (_label, latest) => {
    const { text, trace } = await render([{ ...ALPHA, latest }, BRAVO]);
    expect(stationLine(text)).toBe(shows('KBBB'));
    expect(headParagraphs(text)).toEqual([UNREADABLE_BRAVO]);
    expect(trace).toEqual(['KAAA latest', 'KAAA list', 'KBBB latest']);
  });

  it('shows the nearest station with no note when its list has a dated reading (case 6)', async () => {
    const { text, trace } = await render([
      { ...ALPHA, latest: {}, list: [buildObservation('KAAA', minutesAgo(40))] },
      BRAVO,
    ]);
    expect(stationLine(text)).toBe(shows('KAAA'));
    expect(headParagraphs(text)).toEqual([]);
    expect(substitutionLines(text)).toEqual([]);
    expect(trace).toEqual(['KAAA latest', 'KAAA list']);
  });

  it('names the third station when the nearest fails and the second is undated (case 7)', async () => {
    const { text, trace } = await render([ALPHA, undatedBravo, CHARLIE]);
    expect(stationLine(text)).toBe(shows('KCCC'));
    expect(headParagraphs(text)).toEqual([UNREADABLE_CHARLIE]);
    expect(trace).toEqual(['KAAA latest', 'KBBB latest', 'KBBB list', 'KCCC latest']);
  });

  it('adds no note when the nearest is undated and the station shown is undated too (case 8)', async () => {
    const { text } = await render([{ ...ALPHA, latest: buildEmpty('KAAA', '') }, undatedBravo]);
    expect(stationLine(text)).toBe(shows('KBBB'));
    expect(headParagraphs(text)).toEqual([UNDATED_WARNING]);
    expect(substitutionLines(text)).toEqual([]);
  });

  it('keeps the "A nearer station" sentence when the second is empty (case 9)', async () => {
    const { text } = await render([ALPHA, emptyBravo, CHARLIE]);
    expect(stationLine(text)).toBe(shows('KCCC'));
    expect(headParagraphs(text)).toEqual([
      '*A nearer station (KBBB) gave no temperature, dew point, wind speed or pressure; showing Charlie Field (KCCC), 12.4 mi from the requested point, instead.*',
    ]);
  });

  it.each<[string, StationFixture[], string[]]>([
    ['fresh', [{ ...ALPHA, latest: buildObservation('KAAA', FRESH) }, BRAVO], []],
    ['stale', [staleAlpha, staleBravo], [STALE_WARNING]],
    ['undated', [undatedAlpha, undatedBravo], [UNDATED_WARNING]],
    ['empty', [{ ...ALPHA, latest: buildEmpty('KAAA', minutesAgo(5)) }, emptyBravo], [NO_CORE_NOTE]],
  ])('adds no note when the nearest station is shown %s (case 10)', async (_label, fixtures, head) => {
    const { text } = await render(fixtures);
    expect(stationLine(text)).toBe(shows('KAAA'));
    expect(headParagraphs(text)).toEqual(head);
    expect(substitutionLines(text)).toEqual([]);
  });

  it('shows a substitute 100 km away, with its distance (case 11)', async () => {
    const { text } = await render([ALPHA, { ...BRAVO, geometry: north(100) }]);
    expect(stationLine(text)).toBe(shows('KBBB'));
    expect(substitutionLines(text)).toEqual([
      '*No report could be read from the nearest station (KAAA); showing Bravo Field (KBBB), 62.1 mi from the requested point, instead.*',
    ]);
  });

  it.each<[string, unknown]>([
    ['no geometry', undefined],
    ['a null geometry', null],
    ['text coordinates', { type: 'Point', coordinates: ['-77.0364', '38.9'] }],
    ['a longitude out of range', { type: 'Point', coordinates: [282.9, 38.9] }],
    ['a latitude out of range', { type: 'Point', coordinates: [-77.0364, 398.9] }],
  ])('leaves the distance out when the substitute has %s (case 12)', async (_label, geometry) => {
    const second = { ...BRAVO, geometry };
    const stale = substitutionLines((await render([staleAlpha, second])).text);
    expect(stale).toEqual([
      `*Nearest station (KAAA) has not reported since ${staleSince('12h')}; showing Bravo Field (KBBB) instead.*`,
    ]);
    const unreadable = substitutionLines((await render([ALPHA, second])).text);
    expect(unreadable).toEqual([
      '*No report could be read from the nearest station (KAAA); showing Bravo Field (KBBB) instead.*',
    ]);
    for (const line of [...stale, ...unreadable]) {
      expect(line).not.toMatch(/NaN|null|0\.0|,\s*,/);
    }
  });

  it('prints 0.0 mi for a substitute at the requested point (case 13)', async () => {
    const { text } = await render([ALPHA, { ...BRAVO, geometry: north(0) }]);
    expect(substitutionLines(text)).toEqual([
      '*No report could be read from the nearest station (KAAA); showing Bravo Field (KBBB), 0.0 mi from the requested point, instead.*',
    ]);
  });

  it('measures east and west, not only north and south (case 16)', async () => {
    // Same latitude as the request, 0.1 degrees of longitude east.
    const east = { ...BRAVO, geometry: { type: 'Point', coordinates: [-76.9364, 38.8951] } };
    expect(substitutionLines((await render([ALPHA, east])).text)).toEqual([
      '*No report could be read from the nearest station (KAAA); showing Bravo Field (KBBB), 5.4 mi from the requested point, instead.*',
    ]);
    expect(substitutionLines((await render([ALPHA, east], METRIC)).text)).toEqual([
      '*No report could be read from the nearest station (KAAA); showing Bravo Field (KBBB), 8.7 km from the requested point, instead.*',
    ]);
  });

  it('gives a distance for a station exactly opposite the request (case 17)', async () => {
    // Half the circumference. Rounding once made the haversine result NaN here.
    const opposite = { ...BRAVO, geometry: { type: 'Point', coordinates: [103, -38.01] } };
    for (const [units, distance] of [[{}, '12436.8 mi'], [METRIC, '20015.1 km']] as const) {
      const { text } = await render([ALPHA, opposite], { latitude: 38.01, longitude: -77, ...units });
      expect(substitutionLines(text)).toEqual([
        `*No report could be read from the nearest station (KAAA); showing Bravo Field (KBBB), ${distance} from the requested point, instead.*`,
      ]);
    }
  });

  it('gives the same notes through get_weather_summary (case 15)', async () => {
    const include = { include: ['current'] };
    const stale = await render([staleAlpha, BRAVO], include, handleGetWeatherSummary);
    expect(substitutionLines(stale.text)).toEqual([
      `*Nearest station (KAAA) has not reported since ${staleSince('12h')}; showing Bravo Field (KBBB), 7.5 mi from the requested point, instead.*`,
    ]);
    expect(stationLine(stale.text)).toBe(shows('KBBB'));

    const unreadable = await render([ALPHA, BRAVO], include, handleGetWeatherSummary);
    expect(substitutionLines(unreadable.text)).toEqual([UNREADABLE_BRAVO]);
    expect(stationLine(unreadable.text)).toBe(shows('KBBB'));
  });
});
