/**
 * NOAA current conditions when a station's fresh report has no core reading
 * (temperature, dew point, wind speed, pressure), in `latest` or in its recent
 * list.
 *
 * The report is held, and the walk looks for a station within 25 km of the
 * requested point that has readings. When it finds none, the held report is
 * shown exactly as it would be with no other station in the list.
 *
 * Fixture builders follow tests/unit/noaa-nulled-latest.test.ts (copied, not
 * imported), with a position per station. The clock is pinned (Date only).
 * The 25 km limit and the 3 attempts are written as literals (G160).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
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
import { formatInTimezoneWithZone } from '../../src/utils/timezone.js';
import { remainingToolBudgetMs, runWithToolBudget } from '../../src/utils/toolBudget.js';
import { textOf } from '../helpers/toolResult.js';

/** Washington, DC — inside the US routing boxes, so auto routes to NOAA. */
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

function buildObservation(stationId: string, timestamp: string, tempC: number): ObservationResponse {
  return {
    properties: {
      station: `https://api.weather.gov/stations/${stationId}`,
      timestamp,
      textDescription: 'Sunny',
      temperature: quantity('degC', tempC),
      dewpoint: quantity('degC', 10),
      windDirection: quantity('degree_(angle)', 270),
      windSpeed: quantity('km_h-1', 10),
      barometricPressure: quantity('Pa', 101500),
      relativeHumidity: quantity('percent', 50),
    },
  } as unknown as ObservationResponse;
}

/** A report with a time and every core value null, except those in `core`. */
function buildEmpty(
  stationId: string,
  timestamp: string,
  core: Record<string, ReturnType<typeof quantity>> = {}
): ObservationResponse {
  return {
    properties: {
      station: `https://api.weather.gov/stations/${stationId}`,
      timestamp,
      textDescription: '',
      temperature: quantity('degC', null),
      dewpoint: quantity('degC', null),
      windDirection: quantity('degree_(angle)', null),
      windSpeed: quantity('km_h-1', null),
      barometricPressure: quantity('Pa', null),
      visibility: quantity('m', 16090),
      relativeHumidity: quantity('percent', null),
      ...core,
    },
  } as unknown as ObservationResponse;
}

/** A report with readings and no readable time. */
const buildUndated = (stationId: string): ObservationResponse => buildObservation(stationId, '', 18);

interface StationFixture {
  id: string;
  name: string;
  /** `undefined` leaves the position out. */
  geometry?: unknown;
  timeZone?: string;
  /** Left out: the request fails. */
  latest?: ObservationResponse;
  /** Left out: an empty list. */
  list?: ObservationResponse[];
  /** When present, the station-list entry itself, as the body would hold it. */
  entry?: unknown;
}

const ALPHA: StationFixture = {
  id: 'KAAA', name: 'Alpha Field', geometry: north(5), latest: buildEmpty('KAAA', minutesAgo(5)),
};
/** 12 km = 7.5 mi from the requested point. */
const BRAVO: StationFixture = {
  id: 'KBBB', name: 'Bravo Field', geometry: north(12), latest: buildObservation('KBBB', minutesAgo(20), 18),
};
const CHARLIE: StationFixture = {
  id: 'KCCC', name: 'Charlie Field', geometry: north(20), latest: buildObservation('KCCC', minutesAgo(20), 18),
};
const STALE_AT = minutesAgo(480);

/** A wall clock with no zone: recent in the host's own zone, and not an instant (G162). */
function zoneFreeMinutesAgo(minutes: number): string {
  const at = new Date(NOW.getTime() - minutes * 60_000);
  const two = (value: number): string => String(value).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}` +
    `T${two(at.getHours())}:${two(at.getMinutes())}:00`;
}

function buildNoaaFake(fixtures: StationFixture[]) {
  const stations = {
    type: 'FeatureCollection',
    features: fixtures.map(fixture =>
      'entry' in fixture
        ? fixture.entry
        : {
            geometry: fixture.geometry,
            properties: {
              stationIdentifier: fixture.id,
              name: fixture.name,
              timeZone: fixture.timeZone ?? 'America/New_York',
            },
          }
    ),
  } as unknown as StationCollectionResponse;
  const find = (id: string): StationFixture | undefined => fixtures.find(fixture => fixture.id === id);
  /** Budget left when each read started, in request order. */
  const budgets: Array<{ id: string; kind: 'latest' | 'list'; remaining: number | undefined }> = [];
  return {
    budgets,
    getStations: vi.fn().mockResolvedValue(stations),
    getLatestObservation: vi.fn((id: string): Promise<ObservationResponse> => {
      budgets.push({ id, kind: 'latest', remaining: remainingToolBudgetMs() });
      const latest = find(id)?.latest;
      return latest ? Promise.resolve(latest) : Promise.reject(new Error(`fetch failed for ${id}`));
    }),
    getObservations: vi.fn((id: string): Promise<ObservationCollectionResponse> => {
      budgets.push({ id, kind: 'list', remaining: remainingToolBudgetMs() });
      return Promise.resolve({ type: 'FeatureCollection', features: find(id)?.list ?? [] });
    }),
    getGridpointDataByCoordinates: vi.fn().mockResolvedValue({ properties: {} }),
  };
}

type NoaaFake = ReturnType<typeof buildNoaaFake>;

async function render(
  noaa: NoaaFake,
  handler: typeof handleGetCurrentConditions | typeof handleGetWeatherSummary = handleGetCurrentConditions,
  extra: Record<string, unknown> = {}
): Promise<string> {
  const openMeteo = { getCurrentConditions: vi.fn(), getWeatherDescription: vi.fn() };
  return textOf(
    await handler(
      { ...US_COORDS, ...extra },
      noaa as unknown as NOAAService,
      openMeteo as unknown as OpenMeteoService,
      { isAvailable: () => false } as unknown as NCEIService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService
    )
  );
}

const latestIds = (noaa: NoaaFake): string[] => noaa.getLatestObservation.mock.calls.map(([id]) => id);
const requestedIds = (noaa: NoaaFake): string[] => noaa.budgets.map(({ id }) => id);

/** Every line that names a station substitution, whole. */
const substitutionLines = (text: string): string[] =>
  text.split('\n').filter(line => line.startsWith('*') && line.includes('; showing '));

/** The code of the station whose reading is shown; its whole line is held in `noaa-station-line.test.ts`. */
const stationLine = (text: string): string | undefined =>
  /^\*\*Station:\*\* .+ \(([A-Z0-9]+)\)(?:, .+)?$/m.exec(text)?.[1];
const shows = (id: string): string => id;

const NO_CORE_NOTE =
  'ℹ️ **This station observation has no readable temperature, dew point, wind speed or barometric pressure.** For an airport report, call get_current_conditions with source "metar".';

const BRAVO_FOR_ALPHA =
  '*Nearest station (KAAA) gave no temperature, dew point, wind speed or pressure; showing Bravo Field (KBBB), 7.5 mi from the requested point, instead.*';

describe('NOAA station walk past a report with no core reading', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps the settled limits', () => {
    expect(DisplayThresholds.currentConditions.emptyCoreSearchKm).toBe(25);
    expect(DisplayThresholds.currentConditions.emptyCoreSearchMs).toBe(6000);
    expect(DisplayThresholds.currentConditions.maxStationAttempts).toBe(3);
  });

  it('shows the second station, in its own time zone, with one note (case 1)', async () => {
    const noaa = buildNoaaFake([ALPHA, { ...BRAVO, timeZone: 'America/Chicago' }]);
    const text = await render(noaa);

    const time = formatInTimezoneWithZone(minutesAgo(20), 'America/Chicago', 'medium', '12h');
    // The header whole: the note is a paragraph of its own.
    expect(text.split('\n').slice(0, 9)).toEqual([
      '# Current Weather Conditions',
      '',
      '**Station:** Bravo Field (KBBB), 7.5 mi away',
      `**Time:** ${time} (20 minutes ago)`,
      '',
      BRAVO_FOR_ALPHA,
      '',
      '**Conditions:** Sunny',
      '**Temperature:** 64°F',
    ]);
    expect(substitutionLines(text)).toHaveLength(1);
    expect(text).not.toContain(NO_CORE_NOTE);
  });

  it('accepts a reading from the second station\'s list (case 2)', async () => {
    const noaa = buildNoaaFake([
      ALPHA,
      { ...BRAVO, latest: buildEmpty('KBBB', minutesAgo(5)), list: [buildObservation('KBBB', minutesAgo(40), 18)] },
    ]);
    const text = await render(noaa);

    expect(stationLine(text)).toBe(shows('KBBB'));
    expect(text).toContain('(40 minutes ago)');
    expect(text.split('\n')).toContain('**Temperature:** 64°F');
    expect(substitutionLines(text)).toEqual([BRAVO_FOR_ALPHA]);
    expect(text).not.toContain(NO_CORE_NOTE);
  });

  it('gives the distance in km in metric, and the same answer through the summary (case 3)', async () => {
    const metricLine = BRAVO_FOR_ALPHA.replace('7.5 mi', '12.0 km');

    const metric = await render(buildNoaaFake([ALPHA, BRAVO]), handleGetCurrentConditions, { units: 'metric' });
    expect(substitutionLines(metric)).toEqual([metricLine]);

    const summary = await render(buildNoaaFake([ALPHA, BRAVO]), handleGetWeatherSummary, { include: ['current'] });
    expect(substitutionLines(summary)).toEqual([BRAVO_FOR_ALPHA]);
    expect(summary.split('\n')).toContain('**Temperature:** 64°F');

    const metricSummary = await render(
      buildNoaaFake([ALPHA, BRAVO]), handleGetWeatherSummary, { include: ['current'], units: 'metric' }
    );
    expect(substitutionLines(metricSummary)).toEqual([metricLine]);
  });

  describe('output equals a list with only the nearest station (case 4)', () => {
    it.each<[string, Partial<StationFixture>, boolean]>([
      ['empty', { latest: buildEmpty('KBBB', minutesAgo(5)) }, true],
      ['failing', { latest: undefined }, true],
      ['stale with readings', { latest: buildObservation('KBBB', STALE_AT, 18) }, true],
      ['undated', { latest: buildUndated('KBBB') }, true],
      ['timed with no zone', { latest: buildObservation('KBBB', zoneFreeMinutesAgo(10), 18) }, true],
      ['beyond 25 km', { geometry: north(100) }, false],
      ['with no geometry', { geometry: undefined }, false],
      ['with a null geometry', { geometry: null }, false],
      ['with coordinates that are not a list', { geometry: { type: 'Point', coordinates: '-77,38.9' } }, false],
      ['with text coordinates', { geometry: { type: 'Point', coordinates: ['-77.0364', '38.9'] } }, false],
      ['with a longitude out of range', { geometry: { type: 'Point', coordinates: [282.9636, 38.9] } }, false],
      ['with a latitude out of range', { geometry: { type: 'Point', coordinates: [-77.0364, 398.9] } }, false],
    ])('second station %s', async (_label, change, isRead) => {
      const baseline = await render(buildNoaaFake([ALPHA]));
      expect(stationLine(baseline)).toBe(shows('KAAA'));
      expect(baseline.split('\n')).toContain(NO_CORE_NOTE);

      const noaa = buildNoaaFake([ALPHA, { ...BRAVO, ...change }]);
      expect(await render(noaa)).toBe(baseline);
      expect(requestedIds(noaa).includes('KBBB')).toBe(isRead);
    });
  });

  it('skips a far station without using an attempt (case 5)', async () => {
    const far = (id: string): StationFixture => ({ ...CHARLIE, id, geometry: north(100) });
    const noaa = buildNoaaFake([ALPHA, far('KFA1'), far('KFA2'), far('KFA3'), BRAVO]);
    const text = await render(noaa);

    expect(stationLine(text)).toBe(shows('KBBB'));
    expect(latestIds(noaa)).toEqual(['KAAA', 'KBBB']);
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['with no properties', { geometry: north(12) }],
    ['with no station identifier', { geometry: north(12), properties: {} }],
  ])('skips a station entry that is %s and reads the next one', async (_label, entry) => {
    const bad: StationFixture = { id: 'BAD', name: 'Bad', entry };
    const noaa = buildNoaaFake([ALPHA, bad, bad, bad, BRAVO]);
    const text = await render(noaa);

    expect(stationLine(text)).toBe(shows('KBBB'));
    expect(latestIds(noaa)).toEqual(['KAAA', 'KBBB']);
  });

  it('starts no extra read when the tool budget is spent', async () => {
    const noaa = buildNoaaFake([ALPHA, BRAVO]);
    const text = await runWithToolBudget(0, () => render(noaa));

    expect(stationLine(text)).toBe(shows('KAAA'));
    expect(latestIds(noaa)).toEqual(['KAAA']);
  });

  it('uses a station just under 25 km and not one just over (case 6)', async () => {
    const under = await render(buildNoaaFake([ALPHA, { ...BRAVO, geometry: north(24.99) }]));
    expect(stationLine(under)).toBe(shows('KBBB'));

    const over = await render(buildNoaaFake([ALPHA, { ...BRAVO, geometry: north(25.01) }]));
    expect(stationLine(over)).toBe(shows('KAAA'));
  });

  it('stops at the nearest station when it has one core value, a 0 included (case 7)', async () => {
    const partial = { ...ALPHA, latest: buildEmpty('KAAA', minutesAgo(5), { windSpeed: quantity('km_h-1', 0) }) };
    const noaa = buildNoaaFake([partial, BRAVO]);
    const text = await render(noaa);

    expect(text).toBe(await render(buildNoaaFake([partial])));
    expect(stationLine(text)).toBe(shows('KAAA'));
    // Both sides above come from this build, so the absence is asserted too.
    expect(substitutionLines(text)).toEqual([]);
    expect(noaa.budgets.map(({ id, kind }) => `${id} ${kind}`)).toEqual(['KAAA latest']);
  });

  const staleAlpha: StationFixture = { ...ALPHA, latest: buildObservation('KAAA', STALE_AT, 25) };
  const emptyBravo: StationFixture = { ...BRAVO, latest: buildEmpty('KBBB', minutesAgo(5)) };
  const staleSince = formatInTimezoneWithZone(STALE_AT, 'America/New_York', 'medium', '12h');

  it('keeps the stale sentence when the nearest is stale and the second is empty (case 8)', async () => {
    const text = await render(buildNoaaFake([staleAlpha, emptyBravo, CHARLIE]));

    expect(stationLine(text)).toBe(shows('KCCC'));
    expect(substitutionLines(text)).toEqual([
      `*Nearest station (KAAA) has not reported since ${staleSince}; showing Charlie Field (KCCC), 12.4 mi from the requested point, instead.*`,
    ]);
  });

  it('keeps the undated sentence when the nearest is undated and the second is empty (case 9)', async () => {
    const text = await render(buildNoaaFake([{ ...ALPHA, latest: buildUndated('KAAA') }, emptyBravo, CHARLIE]));

    expect(stationLine(text)).toBe(shows('KCCC'));
    expect(substitutionLines(text)).toEqual([
      '*Nearest station (KAAA) gave no readable observation time; showing Charlie Field (KCCC), 12.4 mi from the requested point, instead.*',
    ]);
  });

  it('names the held station when the nearest one fails (case 10)', async () => {
    const text = await render(buildNoaaFake([{ ...ALPHA, latest: undefined }, emptyBravo, CHARLIE]));

    expect(stationLine(text)).toBe(shows('KCCC'));
    expect(substitutionLines(text)).toEqual([
      '*A nearer station (KBBB) gave no temperature, dew point, wind speed or pressure; showing Charlie Field (KCCC), 12.4 mi from the requested point, instead.*',
    ]);
  });

  describe('attempts (case 11)', () => {
    const failing = (id: string, km: number): StationFixture => ({ id, name: id, geometry: north(km) });

    it('counts a failure after the empty report', async () => {
      const noaa = buildNoaaFake([ALPHA, failing('KF01', 8), failing('KF02', 9), BRAVO, CHARLIE]);
      const text = await render(noaa);

      expect(latestIds(noaa)).toEqual(['KAAA', 'KF01', 'KF02']);
      expect(stationLine(text)).toBe(shows('KAAA'));
    });

    it('does not count a failure before the empty report', async () => {
      const noaa = buildNoaaFake([failing('KF01', 3), failing('KF02', 4), ALPHA, failing('KF03', 8), BRAVO]);
      const text = await render(noaa);

      expect(latestIds(noaa)).toEqual(['KF01', 'KF02', 'KAAA', 'KF03', 'KBBB']);
      expect(stationLine(text)).toBe(shows('KBBB'));
    });

    it('counts a station that answered before the empty report', async () => {
      const noaa = buildNoaaFake([staleAlpha, emptyBravo, failing('KF01', 13), CHARLIE]);
      const text = await render(noaa);

      expect(latestIds(noaa)).toEqual(['KAAA', 'KBBB', 'KF01']);
      expect(stationLine(text)).toBe(shows('KBBB'));
    });
  });

  it('prefers the fresh empty report over an earlier stale reading (case 12)', async () => {
    const emptyCharlie = { ...CHARLIE, latest: buildEmpty('KCCC', minutesAgo(5)) };
    const text = await render(buildNoaaFake([staleAlpha, emptyBravo, emptyCharlie]));

    expect(stationLine(text)).toBe(shows('KBBB'));
    expect(substitutionLines(text)).toEqual([
      `*Nearest station (KAAA) has not reported since ${staleSince}; showing Bravo Field (KBBB), 7.5 mi from the requested point, instead.*`,
    ]);
    expect(text.split('\n')).toContain(NO_CORE_NOTE);
  });

  it('prints no substitution note when only a later station is stale (case 13)', async () => {
    const staleBravo = { ...BRAVO, latest: buildObservation('KBBB', STALE_AT, 18) };
    const emptyCharlie = { ...CHARLIE, latest: buildEmpty('KCCC', minutesAgo(5)) };
    const noaa = buildNoaaFake([ALPHA, staleBravo, emptyCharlie]);
    const text = await render(noaa);

    expect(latestIds(noaa)).toEqual(['KAAA', 'KBBB', 'KCCC']);
    expect(stationLine(text)).toBe(shows('KAAA'));
    expect(substitutionLines(text)).toEqual([]);
    expect(text.split('\n')).toContain(NO_CORE_NOTE);
  });

  it('gives the extra reads a budget of 6 s at most, and the first reads none of their own (case 14)', async () => {
    const noaa = buildNoaaFake([ALPHA, emptyBravo, CHARLIE]);
    await render(noaa);

    const first = noaa.budgets.filter(({ id }) => id === 'KAAA');
    const extra = noaa.budgets.filter(({ id }) => id !== 'KAAA');
    expect(first.map(({ remaining }) => remaining)).toEqual([undefined, undefined]);
    expect(extra.map(({ id, kind }) => `${id} ${kind}`)).toEqual(['KBBB latest', 'KBBB list', 'KCCC latest']);
    for (const { remaining } of extra) {
      expect(remaining).toBeGreaterThan(0);
      expect(remaining).toBeLessThanOrEqual(6000);
    }
  });
});
